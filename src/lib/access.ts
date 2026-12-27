import type { Transaction } from 'kysely';
import type { Database } from '../db/database.js';
import type { DB } from '../db/schema.js';
import { AppError } from './errors.js';

// Who may see what. Residents reach a flat's data through an active membership of that flat
// (households/members.ts `callerIn`) and a society's through any active membership there; guards a
// society's through a current assignment. Someone else's flat is NOT_FOUND (an id reveals nothing);
// a guard off duty there is FORBIDDEN.
type Db = Database | Transaction<DB>;

export async function memberOfSociety(
  db: Db,
  userId: string,
  societyId: string,
) {
  const row = await db
    .selectFrom('memberships')
    .select('id')
    .where('userId', '=', userId)
    .where('societyId', '=', societyId)
    .where('status', '=', 'active')
    .executeTakeFirst();
  if (!row) {
    throw new AppError('NOT_FOUND');
  }
}

// The society admin of this society (the person runs exactly one). FORBIDDEN for anyone else.
export async function adminAt(db: Db, userId: string, societyId: string) {
  const row = await db
    .selectFrom('adminAssignments')
    .select('id')
    .where('userId', '=', userId)
    .where('societyId', '=', societyId)
    .where('endedAt', 'is', null)
    .executeTakeFirst();
  if (!row) {
    throw new AppError('FORBIDDEN');
  }
}

export async function guardAt(db: Db, userId: string, societyId: string) {
  const row = await db
    .selectFrom('guardAssignments')
    .select('id')
    .where('userId', '=', userId)
    .where('societyId', '=', societyId)
    .where('endedAt', 'is', null)
    .executeTakeFirst();
  if (!row) {
    throw new AppError('FORBIDDEN');
  }
}

// Users with an active membership of the flat (who get its notifications).
export async function flatUserIds(db: Db, flatId: string) {
  const rows = await db
    .selectFrom('memberships')
    .select('userId')
    .where('flatId', '=', flatId)
    .where('status', '=', 'active')
    .execute();
  return rows.flatMap(row => (row.userId ? [row.userId] : []));
}

export async function guardUserIds(db: Db, societyId: string) {
  const rows = await db
    .selectFrom('guardAssignments')
    .select('userId')
    .where('societyId', '=', societyId)
    .where('endedAt', 'is', null)
    .execute();
  return rows.map(row => row.userId);
}
