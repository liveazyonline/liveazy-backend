import type { Transaction } from 'kysely';
import type { Database } from '../../db/database.js';
import type { DB } from '../../db/schema.js';

// An SOS as the resident app shows it ("Security is on the way").
type Db = Database | Transaction<DB>;

export function selectSos(db: Db) {
  return db
    .selectFrom('sosEvents as s')
    .innerJoin('flats as f', 'f.id', 's.flatId')
    .leftJoin('users as g', 'g.id', 's.acknowledgedByUserId')
    .leftJoin('users as r', 'r.id', 's.raisedByUserId')
    .select([
      's.id',
      's.kind',
      's.flatId',
      's.societyId',
      's.raisedAt',
      's.acknowledgedAt',
      's.cancelledAt',
      's.resolvedAt',
      'f.label as flat',
      'g.name as guardName',
      'r.name as raisedByName',
    ]);
}

type SosRow = Awaited<
  ReturnType<ReturnType<typeof selectSos>['executeTakeFirstOrThrow']>
>;

export function toSos(row: SosRow) {
  return {
    id: row.id,
    kind: row.kind,
    flat: row.flat,
    raisedAt: row.raisedAt.toISOString(),
    acknowledgedBy: row.guardName ? { name: row.guardName } : null,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    status: row.cancelledAt
      ? ('cancelled' as const)
      : row.resolvedAt
        ? ('resolved' as const)
        : row.acknowledgedAt
          ? ('acknowledged' as const)
          : ('active' as const),
  };
}

export async function sosById(db: Db, id: string) {
  return toSos(
    await selectSos(db).where('s.id', '=', id).executeTakeFirstOrThrow(),
  );
}
