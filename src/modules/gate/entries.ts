import { sql, type Transaction } from 'kysely';
import type { Database } from '../../db/database.js';
import type { DB, EntryKind } from '../../db/schema.js';
import type { Cursor } from '../../lib/cursor.js';
import { AppError } from '../../lib/errors.js';
import type { Storage } from '../../lib/storage.js';
import { containsPattern } from '../../lib/sql.js';
import { compactPlate } from '../../lib/vehicle-number.js';
import { callerIn } from '../households/members.js';

// A visitor's arrival as both apps see it (guard app GateEntry, resident app Visitors).
type Db = Database | Transaction<DB>;

export function selectEntries(db: Db) {
  return db
    .selectFrom('gateEntries as e')
    .innerJoin('flats as f', 'f.id', 'e.flatId')
    .leftJoin('memberships as d', 'd.id', 'e.decidedByMemberId')
    .leftJoin('users as du', 'du.id', 'd.userId')
    .select(eb => [
      'e.id',
      'e.name',
      'e.kind',
      'e.vehicle',
      'e.photoKey',
      'e.status',
      'e.arrivedAt',
      'e.leftAt',
      'e.flatId',
      'e.societyId',
      'e.decidedByMemberId',
      'f.label as flat',
      eb.fn.coalesce('du.name', 'd.name').as('decidedBy'),
    ])
    .where('e.type', '=', 'visitor')
    .$narrowType<{ kind: EntryKind; name: string }>();
}

type EntryRow = Awaited<
  ReturnType<ReturnType<typeof selectEntries>['executeTakeFirstOrThrow']>
>;

// Async: the photo's view link is signed here (null storage = development, no photos).
type VisitorRow = Pick<
  EntryRow,
  | 'id'
  | 'name'
  | 'kind'
  | 'vehicle'
  | 'photoKey'
  | 'status'
  | 'arrivedAt'
  | 'leftAt'
  | 'flat'
  | 'decidedBy'
> & { decidedByMemberId?: string | null };

export async function toEntry(storage: Storage | null, row: VisitorRow) {
  return {
    type: 'visitor' as const,
    id: row.id,
    name: row.name,
    kind: row.kind,
    flat: row.flat,
    vehicle: row.vehicle ?? undefined,
    photoUrl:
      storage && row.photoKey ? await storage.viewUrl(row.photoKey) : undefined,
    status: row.status,
    decidedBy: row.decidedBy ?? undefined,
    // For the resident app (decidedByMe); the guard app's schema leaves it out.
    decidedByMemberId: row.decidedByMemberId ?? undefined,
    arrivedAt: row.arrivedAt.toISOString(),
    leftAt: row.leftAt?.toISOString(),
  };
}

export function toEntries(storage: Storage | null, rows: EntryRow[]) {
  return Promise.all(rows.map(row => toEntry(storage, row)));
}

export async function entryById(db: Db, storage: Storage | null, id: string) {
  return toEntry(
    storage,
    await selectEntries(db).where('e.id', '=', id).executeTakeFirstOrThrow(),
  );
}

export type EntryFeedFilters = {
  hours?: number;
  from?: string;
  to?: string;
  type?: 'visitor' | 'resident';
  kind?: EntryRow['kind'];
  status?: EntryRow['status'];
  search?: string;
  after?: Cursor | null;
};

// Everyone through the gate, visitors and residents, one indexed list per society.
function selectGateFeed(db: Db) {
  return db
    .selectFrom('gateEntries as e')
    .innerJoin('flats as f', 'f.id', 'e.flatId')
    .leftJoin('memberships as d', 'd.id', 'e.decidedByMemberId')
    .leftJoin('users as du', 'du.id', 'd.userId')
    .leftJoin('memberships as m', 'm.id', 'e.memberId')
    .leftJoin('users as mu', 'mu.id', 'm.userId')
    .select(eb => [
      'e.id',
      'e.type',
      'e.name',
      'e.kind',
      'e.vehicle',
      'e.photoKey',
      'e.status',
      'e.arrivedAt',
      'e.leftAt',
      'f.label as flat',
      'm.role as role',
      eb.fn.coalesce('du.name', 'd.name').as('decidedBy'),
      eb.fn.coalesce('mu.name', 'm.name').as('memberName'),
    ]);
}

type FeedRow = Awaited<
  ReturnType<ReturnType<typeof selectGateFeed>['executeTakeFirstOrThrow']>
>;

// The guard's Gate and Log: newest first, filtered. A search matches a visitor's name, the flat,
// a plate, or a resident's name.
export function selectEntryFeed(
  db: Db,
  societyId: string,
  filters: EntryFeedFilters,
) {
  const { hours, from, to, type, kind, status, search, after } = filters;
  let query = selectGateFeed(db).where('e.societyId', '=', societyId);
  if (hours) {
    query = query.where(
      'e.arrivedAt',
      '>=',
      new Date(Date.now() - hours * 3_600_000),
    );
  }
  if (from) {
    query = query.where('e.arrivedAt', '>=', new Date(from));
  }
  if (to) {
    query = query.where('e.arrivedAt', '<', new Date(to));
  }
  // kind and status only exist on visitors (a resident is always "approved").
  const visitorsOnly =
    type === 'visitor' || kind !== undefined || status !== undefined;
  if (visitorsOnly) {
    query = query.where('e.type', '=', 'visitor');
  } else if (type) {
    query = query.where('e.type', '=', type);
  }
  if (kind) {
    query = query.where('e.kind', '=', kind);
  }
  if (status) {
    query = query.where('e.status', '=', status);
  }
  if (search) {
    const like = containsPattern(search);
    const plate = compactPlate(search);
    query = query.where(eb =>
      eb.or([
        eb('e.name', 'ilike', like),
        eb('mu.name', 'ilike', like),
        eb('m.name', 'ilike', like),
        eb('f.label', 'ilike', like),
        ...(plate ? [eb('e.vehicle', 'like', `%${plate}%`)] : []),
      ]),
    );
  }
  if (after) {
    query = query.where(eb =>
      eb(
        eb.refTuple('e.arrivedAt', 'e.id'),
        '<',
        eb.tuple(new Date(after.at), after.id),
      ),
    );
  }
  return query.orderBy('e.arrivedAt', 'desc').orderBy('e.id', 'desc');
}

// A visitor, or a resident walking in (no photo, status or vehicle).
export async function toFeedEntry(storage: Storage | null, row: FeedRow) {
  if (row.type === 'visitor' && row.kind && row.name) {
    return toEntry(storage, { ...row, kind: row.kind, name: row.name });
  }
  return {
    type: 'resident' as const,
    id: row.id,
    name: row.memberName ?? '',
    flat: row.flat,
    role: row.role ?? 'resident',
    arrivedAt: row.arrivedAt.toISOString(),
  };
}

export function toFeedEntries(storage: Storage | null, rows: FeedRow[]) {
  return Promise.all(rows.map(row => toFeedEntry(storage, row)));
}

export async function feedEntryById(
  db: Db,
  storage: Storage | null,
  id: string,
) {
  return toFeedEntry(
    storage,
    await selectGateFeed(db).where('e.id', '=', id).executeTakeFirstOrThrow(),
  );
}

export type NewVisitor = {
  societyId: string;
  guardId: string;
  clientId: string;
  flat: string;
  block?: string;
  kind: EntryRow['kind'];
  name: string;
  phone: string;
  vehicle?: string;
  photoKey: string;
};

function entryIdByClientId(db: Db, societyId: string, clientId: string) {
  return db
    .selectFrom('gateEntries')
    .select('id')
    .where('societyId', '=', societyId)
    .where('clientId', '=', clientId)
    .executeTakeFirst();
}

// A visitor at the gate, saved as waiting for the flat's answer. The photo is already in R2
// (uploaded by the guard app through POST …/visitor-photos); only a key in this society's folder is
// accepted. A retry with the same clientId returns the first entry (created: false), so the flat
// is asked only once.
export async function addVisitorEntry(
  db: Database,
  storage: Storage | null,
  visitor: NewVisitor,
) {
  const { societyId, clientId } = visitor;
  const existing = await entryIdByClientId(db, societyId, clientId);
  if (existing) {
    return {
      entry: await entryById(db, storage, existing.id),
      created: false,
    };
  }

  let flatQuery = db
    .selectFrom('flats as f')
    .leftJoin('blocks as b', 'b.id', 'f.blockId')
    .select(['f.id', 'f.label'])
    .where('f.societyId', '=', societyId)
    .where(sql`upper(f.label)`, '=', visitor.flat.toUpperCase());
  if (visitor.block) {
    flatQuery = flatQuery.where(
      sql`upper(b.name)`,
      '=',
      visitor.block.toUpperCase(),
    );
  }
  const flat = await flatQuery.executeTakeFirst();
  if (!flat) {
    throw new AppError('FLAT_NOT_FOUND');
  }
  if (!visitor.photoKey.startsWith(`visitors/${societyId}/`)) {
    throw new AppError('VALIDATION_FAILED', { fields: ['photoKey'] });
  }
  const vehicle = visitor.vehicle ? compactPlate(visitor.vehicle) : '';

  // Two retries racing past the check above: the unique (societyId, clientId) keeps one.
  const inserted = await db
    .insertInto('gateEntries')
    .values({
      societyId,
      flatId: flat.id,
      kind: visitor.kind,
      name: visitor.name,
      phone: visitor.phone,
      vehicle: vehicle || null,
      photoKey: visitor.photoKey,
      createdByUserId: visitor.guardId,
      clientId,
    })
    .onConflict(oc => oc.columns(['societyId', 'clientId']).doNothing())
    .returning('id')
    .executeTakeFirst();
  const id =
    inserted?.id ?? (await entryIdByClientId(db, societyId, clientId))?.id;
  if (!id) {
    throw new Error('Gate entry vanished after a clientId conflict');
  }
  return {
    entry: await entryById(db, storage, id),
    created: Boolean(inserted),
    flatId: flat.id,
  };
}

export type EntryDecision = {
  userId: string;
  flatId: string;
  entryId: string;
  decision: 'approve' | 'deny';
};

// A resident's answer to a visitor at the gate. Also sent by the notification's buttons, possibly
// twice: the first answer from anyone in the flat wins; the same answer again from the same person
// returns the entry (changed: false), so nobody is notified twice.
export async function decideEntry(
  db: Database,
  { userId, flatId, entryId, decision }: EntryDecision,
) {
  const status = decision === 'approve' ? 'approved' : 'denied';
  const caller = await callerIn(db, userId, flatId);

  const changed = await db.transaction().execute(async trx => {
    const current = await trx
      .selectFrom('gateEntries')
      .select(['status', 'decidedByMemberId'])
      .where('id', '=', entryId)
      .where('type', '=', 'visitor')
      .where('flatId', '=', flatId)
      .forUpdate()
      .executeTakeFirst();
    if (!current) {
      throw new AppError('NOT_FOUND');
    }
    if (current.status !== 'waiting') {
      if (
        current.status === status &&
        current.decidedByMemberId === caller.memberId
      ) {
        return false;
      }
      // Says who answered first, so the app can show "Priya already let them in".
      const decider = current.decidedByMemberId
        ? await trx
            .selectFrom('memberships as m')
            .leftJoin('users as u', 'u.id', 'm.userId')
            .select(eb => eb.fn.coalesce('u.name', 'm.name').as('name'))
            .where('m.id', '=', current.decidedByMemberId)
            .executeTakeFirst()
        : undefined;
      throw new AppError('ALREADY_DECIDED', {
        status: current.status,
        by: decider?.name ?? undefined,
      });
    }
    await trx
      .updateTable('gateEntries')
      .set({
        status,
        decidedByMemberId: caller.memberId,
        decidedAt: sql<Date>`now()`,
      })
      .where('id', '=', entryId)
      .execute();
    return true;
  });
  return {
    changed,
    approved: status === 'approved',
    caller,
  };
}
