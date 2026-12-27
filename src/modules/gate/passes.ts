import { randomBytes, randomInt } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import type { Database } from '../../db/database.js';
import type { DB } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { addDays, istTimestamp, minuteNow, today } from '../../lib/time.js';
import { matchingCounter } from '../../lib/totp.js';
import { callerIn } from '../households/members.js';
import type { entryKind } from './schemas.js';

// Gate passes: a visitor invited ahead. qrToken (144 random bits) is all the QR carries; the
// 6-digit code is the fallback, unique among the society's passes still in use.
type PassRow = {
  id: string;
  name: string;
  phone: string | null;
  kind: z.infer<typeof entryKind>;
  startDay: string;
  endDay: string;
  fromMinute: number;
  toMinute: number;
  qrToken: string;
  code: string;
  usedAt: Date | null;
};

export function toPass(row: PassRow) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone ?? undefined,
    kind: row.kind,
    startDay: row.startDay,
    endDay: row.endDay,
    from: row.fromMinute,
    to: row.toMinute,
    qrToken: row.qrToken,
    code: row.code,
    usedAt: row.usedAt?.toISOString(),
  };
}

export type PassCheckResult =
  'allowed' | 'notYet' | 'expired' | 'used' | 'notValid';

// Whether the pass lets someone in right now.
export function passState(
  row: PassRow & { cancelledAt?: Date | null },
): PassCheckResult {
  if (row.usedAt) {
    return 'used';
  }
  if (row.cancelledAt) {
    return 'expired';
  }
  const day = today();
  const minute = minuteNow();
  if (day > row.endDay || (day === row.endDay && minute >= row.toMinute)) {
    return 'expired';
  }
  if (day < row.startDay || minute < row.fromMinute) {
    return 'notYet';
  }
  return minute < row.toMinute ? 'allowed' : 'notYet';
}

export const newQrToken = () => randomBytes(18).toString('base64url');

// A code no unused, unexpired pass of the society has. Called inside the society's lock.
export async function newPassCode(trx: Transaction<DB>, societyId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`passes:${societyId}`}))`.execute(
    trx,
  );
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const taken = await trx
      .selectFrom('gatePasses')
      .select('id')
      .where('societyId', '=', societyId)
      .where('code', '=', code)
      .where('usedAt', 'is', null)
      .where('endDay', '>=', today())
      .executeTakeFirst();
    if (!taken) {
      return code;
    }
  }
  throw new Error('No free pass code');
}

// A resident's rotating QR: "LIVEAZY-RESIDENT:<residentId>:<8-digit TOTP code>".
const RESIDENT_QR = /^LIVEAZY-RESIDENT:([A-Za-z0-9]{8,32}):(\d{8})$/;

export type PassInput = { qr: string } | { code: string };

const notValid = { result: 'notValid' as const };

// What a scanned QR or typed code is. Lets no one in (that's admitPass).
export async function checkPass(
  db: Database,
  societyId: string,
  input: PassInput,
) {
  const resident = 'qr' in input ? RESIDENT_QR.exec(input.qr) : null;
  if (resident?.[1] && resident[2]) {
    return checkResidentPass(db, societyId, resident[1], resident[2]);
  }

  let query = db
    .selectFrom('gatePasses as p')
    .innerJoin('flats as f', 'f.id', 'p.flatId')
    .leftJoin('memberships as m', 'm.id', 'p.createdByMemberId')
    .leftJoin('users as u', 'u.id', 'm.userId')
    .selectAll('p')
    .select(eb => [
      'f.label as flat',
      eb.fn.coalesce('u.name', 'm.name').as('invitedBy'),
    ])
    .where('p.societyId', '=', societyId);
  // Codes are reused once a pass is over, so a code means the society's current pass with it
  // (unused first: NULLs sort first in descending order).
  query =
    'qr' in input
      ? query.where('p.qrToken', '=', input.qr)
      : query
          .where('p.code', '=', input.code)
          .where('p.endDay', '>=', today())
          .orderBy('p.usedAt', 'desc');
  const pass = await query.executeTakeFirst();
  if (!pass) {
    return notValid;
  }
  return {
    result: passState(pass),
    passId: pass.id,
    holder: {
      type: 'visitor' as const,
      name: pass.name,
      kind: pass.kind,
      flat: pass.flat,
      invitedBy: pass.invitedBy ?? undefined,
      validFrom: istTimestamp(pass.startDay, pass.fromMinute),
      validUntil: istTimestamp(pass.endDay, pass.toMinute),
    },
  };
}

async function checkResidentPass(
  db: Database,
  societyId: string,
  residentId: string,
  code: string,
) {
  const pass = await db
    .selectFrom('residentPasses as p')
    .innerJoin('memberships as m', 'm.id', 'p.memberId')
    .innerJoin('flats as f', 'f.id', 'm.flatId')
    .innerJoin('users as u', 'u.id', 'm.userId')
    .select(['p.id', 'p.secret', 'u.name', 'f.label as flat'])
    .where('p.residentId', '=', residentId)
    .where('m.societyId', '=', societyId)
    .where('m.status', '=', 'active')
    .where('u.status', '=', 'active')
    .executeTakeFirst();
  const counter = pass ? matchingCounter(pass.secret, code) : null;
  if (!pass || counter === null) {
    return notValid;
  }
  // Each code works once: a screenshot of a code already shown is refused.
  // The same code works again for a few seconds (a guard scanning twice).
  const fresh = await db
    .updateTable('residentPasses')
    .set({
      lastCounter: String(counter),
      lastUsedAt: sql<Date>`CASE WHEN last_counter < ${counter} THEN now() ELSE last_used_at END`,
    })
    .where('id', '=', pass.id)
    .where(
      sql<boolean>`(last_counter < ${counter} OR (last_counter = ${counter} AND last_used_at > now() - interval '15 seconds'))`,
    )
    .returning('id')
    .executeTakeFirst();
  if (!fresh) {
    return notValid;
  }
  return {
    result: 'allowed' as const,
    passId: pass.id,
    holder: { type: 'resident' as const, name: pass.name, flat: pass.flat },
  };
}

export type Admission = {
  societyId: string;
  passId: string;
  guardId: string;
  clientId: string;
};

// Lets an allowed pass holder in. A visitor gets an approved entry and the pass is used up (in one
// transaction, the pass row locked); a resident walking in gets a resident entry (no notification:
// flatId is null). A retry
// with the same clientId returns the first entry (created: false).
export async function admitPass(db: Database, admission: Admission) {
  const { societyId, passId, guardId, clientId } = admission;
  const resident = await db
    .selectFrom('residentPasses as p')
    .innerJoin('memberships as m', 'm.id', 'p.memberId')
    .select(['m.id as memberId', 'm.flatId'])
    .where('p.id', '=', passId)
    .where('m.societyId', '=', societyId)
    .executeTakeFirst();
  if (resident) {
    // A resident walking in is an entry of type 'resident'. Scanning twice within a few seconds is
    // one entry; a retry with the same clientId is too.
    const recent = await db
      .selectFrom('gateEntries')
      .select('id')
      .where('memberId', '=', resident.memberId)
      .where('arrivedAt', '>', sql<Date>`now() - interval '15 seconds'`)
      .executeTakeFirst();
    if (recent) {
      return { entryId: recent.id, flatId: null, created: false };
    }
    const inserted = await db
      .insertInto('gateEntries')
      .values({
        societyId,
        flatId: resident.flatId,
        type: 'resident',
        memberId: resident.memberId,
        status: 'approved',
        createdByUserId: guardId,
        clientId,
      })
      .onConflict(oc => oc.columns(['societyId', 'clientId']).doNothing())
      .returning('id')
      .executeTakeFirst();
    const entryId =
      inserted?.id ??
      (
        await db
          .selectFrom('gateEntries')
          .select('id')
          .where('societyId', '=', societyId)
          .where('clientId', '=', clientId)
          .executeTakeFirst()
      )?.id;
    if (!entryId) {
      throw new Error('Gate entry vanished after a clientId conflict');
    }
    // flatId stays null: nobody is notified when a resident walks in.
    return { entryId, flatId: null, created: Boolean(inserted) };
  }

  return db.transaction().execute(async trx => {
    const repeat = await trx
      .selectFrom('gateEntries')
      .select(['id', 'flatId'])
      .where('societyId', '=', societyId)
      .where('clientId', '=', clientId)
      .where('type', '=', 'visitor')
      .executeTakeFirst();
    if (repeat) {
      return { entryId: repeat.id, flatId: repeat.flatId, created: false };
    }
    const pass = await trx
      .selectFrom('gatePasses')
      .selectAll()
      .where('id', '=', passId)
      .where('societyId', '=', societyId)
      .forUpdate()
      .executeTakeFirst();
    if (!pass) {
      throw new AppError('NOT_FOUND');
    }
    const state = passState(pass);
    if (state !== 'allowed') {
      throw new AppError(state === 'used' ? 'PASS_USED' : 'NOT_ALLOWED', {
        result: state,
      });
    }
    await trx
      .updateTable('gatePasses')
      .set({ usedAt: sql<Date>`now()` })
      .where('id', '=', pass.id)
      .execute();
    const entry = await trx
      .insertInto('gateEntries')
      .values({
        societyId,
        flatId: pass.flatId,
        kind: pass.kind,
        name: pass.name,
        phone: pass.phone,
        status: 'approved',
        decidedByMemberId: pass.createdByMemberId,
        decidedAt: sql<Date>`now()`,
        passId: pass.id,
        createdByUserId: guardId,
        clientId,
      })
      .returning(['id', 'flatId'])
      .executeTakeFirstOrThrow();
    return { entryId: entry.id, flatId: entry.flatId, created: true };
  });
}

// The longest a single pass can run.
const MAX_PASS_DAYS = 31;

export type NewPass = {
  name: string;
  phone?: string;
  kind: PassRow['kind'];
  startDay: string;
  endDay: string;
  from: number;
  to: number;
  // One per tap of "Create": a retry returns the first pass.
  clientId: string;
};

// A resident invites a visitor ahead: a pass from today on, at most MAX_PASS_DAYS long, with a
// fresh QR token and a 6-digit code.
export async function createPass(
  db: Database,
  userId: string,
  flatId: string,
  pass: NewPass,
) {
  const caller = await callerIn(db, userId, flatId);
  const findRepeat = () =>
    db
      .selectFrom('gatePasses')
      .selectAll()
      .where('createdByMemberId', '=', caller.memberId)
      .where('clientId', '=', pass.clientId)
      .executeTakeFirst();
  const repeat = await findRepeat();
  if (repeat) {
    return toPass(repeat);
  }
  if (
    pass.startDay < today() ||
    pass.endDay < pass.startDay ||
    pass.endDay > addDays(pass.startDay, MAX_PASS_DAYS - 1)
  ) {
    throw new AppError('INVALID_DAYS');
  }
  const created = await db.transaction().execute(async trx =>
    trx
      .insertInto('gatePasses')
      .values({
        societyId: caller.societyId,
        flatId,
        createdByMemberId: caller.memberId,
        name: pass.name,
        phone: pass.phone ?? null,
        kind: pass.kind,
        startDay: pass.startDay,
        endDay: pass.endDay,
        fromMinute: pass.from,
        toMinute: pass.to,
        qrToken: newQrToken(),
        code: await newPassCode(trx, caller.societyId),
        clientId: pass.clientId,
      })
      // Two taps at once: the unique index lets one in, the other gets that pass.
      .onConflict(conflict =>
        conflict
          .columns(['createdByMemberId', 'clientId'])
          .where('clientId', 'is not', null)
          .doNothing(),
      )
      .returningAll()
      .executeTakeFirst(),
  );
  const result = created ?? (await findRepeat());
  if (!result) {
    throw new AppError('INTERNAL');
  }
  return toPass(result);
}

// Cancels a pass before it's used; anyone in the flat may. The delete itself checks it is still
// unused, so a guard admitting the visitor at the same moment wins.
export async function cancelPass(
  db: Database,
  userId: string,
  flatId: string,
  passId: string,
) {
  await callerIn(db, userId, flatId);
  const deleted = await db
    .deleteFrom('gatePasses')
    .where('id', '=', passId)
    .where('flatId', '=', flatId)
    .where('usedAt', 'is', null)
    .returning('id')
    .executeTakeFirst();
  if (deleted) {
    return;
  }
  // Not deleted: used already, or not this flat's.
  const used = await db
    .selectFrom('gatePasses')
    .select('id')
    .where('id', '=', passId)
    .where('flatId', '=', flatId)
    .executeTakeFirst();
  throw new AppError(used ? 'PASS_USED' : 'NOT_FOUND');
}
