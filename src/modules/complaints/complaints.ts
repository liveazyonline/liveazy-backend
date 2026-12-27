import { sql, type Transaction } from 'kysely';
import type { Database } from '../../db/database.js';
import type { DB } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import type { Storage } from '../../lib/storage.js';
import type { z } from 'zod';
import { PROOF_DAYS, type newComplaintBody } from './schemas.js';

// Complaints: reading them for the apps, and what a resident can do (raise, write, confirm the fix,
// reopen). The society office's side (list, acknowledge) is in modules/admin/complaints.ts.
type Db = Database | Transaction<DB>;

// Open complaints a flat may have at once (stops a stuck button from flooding the office).
const MAX_OPEN_PER_FLAT = 30;

// A complaint with the office's latest message.
export function selectComplaints(db: Db) {
  return db
    .selectFrom('complaints as c')
    .select(eb => [
      'c.id',
      'c.societyId',
      'c.flatId',
      'c.category',
      'c.area',
      'c.title',
      'c.details',
      'c.photoKey',
      'c.status',
      'c.confirmedAt',
      'c.createdAt',
      'c.updatedAt',
      eb
        .selectFrom('complaintEvents as e')
        .select('e.text')
        .whereRef('e.complaintId', '=', 'c.id')
        .where('e.source', '=', 'office')
        .where('e.text', 'is not', null)
        .orderBy('e.createdAt', 'desc')
        .orderBy('e.id', 'desc')
        .limit(1)
        .as('latestUpdate'),
    ]);
}

export type ComplaintRow = Awaited<
  ReturnType<ReturnType<typeof selectComplaints>['executeTakeFirstOrThrow']>
>;

export const toSummary = (row: ComplaintRow) => ({
  id: row.id,
  category: row.category,
  area: row.area,
  title: row.title,
  status: row.status,
  confirmed: row.confirmedAt !== null,
  updatedAt: row.updatedAt.toISOString(),
  latestUpdate: row.latestUpdate,
});

// The complaint with its steps, oldest first, and a view link for the photo.
export async function toDetail(
  db: Db,
  storage: Storage | null,
  row: ComplaintRow,
) {
  const [events, photoUrl] = await Promise.all([
    db
      .selectFrom('complaintEvents')
      .select(['id', 'source', 'text', 'statusAfter', 'proofKey', 'createdAt'])
      .where('complaintId', '=', row.id)
      .orderBy('createdAt')
      .orderBy('id')
      .execute(),
    storage && row.photoKey ? storage.viewUrl(row.photoKey) : undefined,
  ]);
  return {
    ...toSummary(row),
    details: row.details,
    photoUrl,
    raisedAt: row.createdAt.toISOString(),
    timeline: await Promise.all(
      events.map(async event => {
        const expiresAt = new Date(
          event.createdAt.getTime() + PROOF_DAYS * 86_400_000,
        );
        return {
          id: event.id,
          from: event.source,
          text: event.text,
          status: event.statusAfter,
          at: event.createdAt.toISOString(),
          proof: event.proofKey
            ? {
                url:
                  storage && expiresAt > new Date()
                    ? await storage.viewUrl(event.proofKey)
                    : undefined,
                expiresAt: expiresAt.toISOString(),
              }
            : null,
        };
      }),
    ),
  };
}

// A flat's complaint, or NOT_FOUND (someone else's flat reveals nothing).
export async function complaintOfFlat(db: Db, flatId: string, id: string) {
  const row = await selectComplaints(db)
    .where('c.id', '=', id)
    .where('c.flatId', '=', flatId)
    .executeTakeFirst();
  if (!row) {
    throw new AppError('NOT_FOUND');
  }
  return row;
}

type NewComplaint = z.infer<typeof newComplaintBody>;

// Raises a complaint. A retry with the same clientId returns the first one (created: false).
export async function raiseComplaint(
  db: Database,
  who: { userId: string; societyId: string; flatId: string },
  input: NewComplaint,
) {
  if (
    input.photoKey !== undefined &&
    !input.photoKey.startsWith(`complaints/${who.societyId}/`)
  ) {
    throw new AppError('VALIDATION_FAILED', { fields: ['photoKey'] });
  }
  const existing = await db
    .selectFrom('complaints')
    .select('id')
    .where('raisedByUserId', '=', who.userId)
    .where('clientId', '=', input.clientId)
    .executeTakeFirst();
  if (existing) {
    return { id: existing.id, created: false };
  }
  return db.transaction().execute(async trx => {
    const open = await trx
      .selectFrom('complaints')
      .select(eb => eb.fn.countAll<string>().as('count'))
      .where('flatId', '=', who.flatId)
      .where(eb =>
        eb.or([eb('status', '!=', 'resolved'), eb('confirmedAt', 'is', null)]),
      )
      .executeTakeFirstOrThrow();
    if (Number(open.count) >= MAX_OPEN_PER_FLAT) {
      throw new AppError('TOO_MANY_COMPLAINTS');
    }
    const row = await trx
      .insertInto('complaints')
      .values({
        societyId: who.societyId,
        flatId: who.flatId,
        raisedByUserId: who.userId,
        category: input.category,
        area: input.area,
        title: input.title,
        details: input.details,
        photoKey: input.photoKey ?? null,
        clientId: input.clientId,
      })
      // Two taps at once: the second finds the first one's row.
      .onConflict(oc => oc.columns(['raisedByUserId', 'clientId']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!row) {
      const first = await trx
        .selectFrom('complaints')
        .select('id')
        .where('raisedByUserId', '=', who.userId)
        .where('clientId', '=', input.clientId)
        .executeTakeFirstOrThrow();
      return { id: first.id, created: false };
    }
    await trx
      .insertInto('complaintEvents')
      .values({
        complaintId: row.id,
        authorUserId: who.userId,
        source: 'resident',
        statusAfter: 'sent',
      })
      .execute();
    return { id: row.id, created: true };
  });
}

// What the resident does on an existing complaint. Each locks the row first, so two taps (or the
// office acting at the same moment) can't both go through on an outdated state.
type Step = 'message' | 'confirm' | 'reopen';

export async function residentStep(
  db: Database,
  who: { userId: string; flatId: string },
  complaintId: string,
  step: Step,
  text: string | undefined,
) {
  await db.transaction().execute(async trx => {
    const current = await trx
      .selectFrom('complaints')
      .select(['id', 'status', 'confirmedAt'])
      .where('id', '=', complaintId)
      .where('flatId', '=', who.flatId)
      .forUpdate()
      .executeTakeFirst();
    if (!current) {
      throw new AppError('NOT_FOUND');
    }
    const closed =
      current.status === 'resolved' && current.confirmedAt !== null;
    if (step === 'message' && closed) {
      throw new AppError('COMPLAINT_CLOSED');
    }
    // "Is it fixed?" only applies to a resolved complaint that is still waiting for an answer.
    if (step !== 'message' && (current.status !== 'resolved' || closed)) {
      throw new AppError('COMPLAINT_STATE');
    }
    if (step === 'confirm') {
      await trx
        .updateTable('complaints')
        .set({ confirmedAt: sql<Date>`now()` })
        .where('id', '=', current.id)
        .execute();
    } else if (step === 'reopen') {
      await trx
        .updateTable('complaints')
        .set({ status: 'sent' })
        .where('id', '=', current.id)
        .execute();
    } else {
      // Only to move "latest activity" (the list is ordered by it).
      await trx
        .updateTable('complaints')
        .set({ status: sql<'sent'>`status` })
        .where('id', '=', current.id)
        .execute();
    }
    await trx
      .insertInto('complaintEvents')
      .values({
        complaintId: current.id,
        authorUserId: who.userId,
        source: 'resident',
        text:
          text ??
          (step === 'confirm'
            ? 'It is fixed.'
            : step === 'reopen'
              ? 'Reopened.'
              : null),
        statusAfter: step === 'reopen' ? 'sent' : null,
      })
      .execute();
  });
}
