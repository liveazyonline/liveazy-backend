import { sql, type Transaction } from 'kysely';
import type { Database } from '../../db/database.js';
import type { DB, Household, MemberRole } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';

// Who may do what in a flat, and the queries behind /flats/{flatId}/members.
//   Owner:    adds / removes their household's residents, and the tenant (the whole tenant
//             household goes with them).
//   Tenant:   adds / removes their own household's residents.
//   Resident: only views.
// Nobody removes themselves here, so a flat always keeps its owner.

export const INVITE_TTL_HOURS = 24;
// "Send invite again" at most this often.
const RESEND_AFTER_MINUTES = 60;

type Db = Database | Transaction<DB>;

export type Caller = {
  memberId: string;
  userId: string;
  name: string;
  phone: string;
  role: MemberRole;
  household: Household;
  societyId: string;
  flat: string;
  society: string;
};

type Target = { id: string; role: MemberRole; household: Household };

// The signed-in user's active membership in this flat. Not a member: NOT_FOUND (a flat id alone
// doesn't reveal that the flat exists).
export async function callerIn(db: Db, userId: string, flatId: string) {
  const row = await db
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.userId')
    .innerJoin('flats as f', 'f.id', 'm.flatId')
    .innerJoin('societies as s', 's.id', 'm.societyId')
    .select([
      'm.id as memberId',
      'm.userId',
      'u.name',
      'u.phone',
      'm.role',
      'm.household',
      'm.societyId',
      'f.label as flat',
      's.name as society',
    ])
    .where('m.flatId', '=', flatId)
    .where('m.userId', '=', userId)
    .where('m.status', '=', 'active')
    .executeTakeFirst();
  if (!row?.userId) {
    throw new AppError('NOT_FOUND');
  }
  return { ...row, userId: row.userId } satisfies Caller;
}

export function canRemove(caller: Caller, target: Target) {
  if (target.id === caller.memberId) {
    return false;
  }
  if (caller.role === 'owner') {
    return (
      (target.household === 'owner' && target.role === 'resident') ||
      target.role === 'tenant'
    );
  }
  if (caller.role === 'tenant') {
    return target.household === 'tenant' && target.role === 'resident';
  }
  return false;
}

// The household a new person joins, or NOT_ALLOWED.
export function householdForNew(
  caller: Caller,
  role: 'resident' | 'tenant',
): Household {
  if (caller.role === 'owner') {
    return role === 'tenant' ? 'tenant' : 'owner';
  }
  if (caller.role === 'tenant' && role === 'resident') {
    return 'tenant';
  }
  throw new AppError('NOT_ALLOWED');
}

// Serialises changes to one flat's people (adding a tenant, the duplicate-number check).
export async function lockFlat(trx: Transaction<DB>, flatId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`flat:${flatId}`}))`.execute(
    trx,
  );
}

export function inviteExpiry() {
  return sql<Date>`now() + make_interval(hours => ${INVITE_TTL_HOURS})`;
}

// Seconds until the invite may be sent again, or 0.
export function resendWaitSeconds(inviteExpiresAt: Date) {
  const sentAt = inviteExpiresAt.getTime() - INVITE_TTL_HOURS * 3_600_000;
  const allowedAt = sentAt + RESEND_AFTER_MINUTES * 60_000;
  return Math.max(0, Math.ceil((allowedAt - Date.now()) / 1000));
}

// Both households of the flat: owner's first, then the tenant's; within one, the head first.
export async function listMembers(
  db: Db,
  flatId: string,
  callerUserId: string,
  onlyId?: string,
) {
  let query = db
    .selectFrom('memberships as m')
    .leftJoin('users as u', 'u.id', 'm.userId')
    .select(eb => [
      'm.id',
      // Joined people go by their own name; invited ones by the name they were added with.
      eb.fn.coalesce('u.name', 'm.name').as('name'),
      'm.phone',
      'm.role',
      'm.household',
      'm.status',
      'm.userId',
      'm.inviteExpiresAt',
    ])
    .where('m.flatId', '=', flatId)
    .where('m.archivedAt', 'is', null);
  if (onlyId) {
    query = query.where('m.id', '=', onlyId);
  }
  const rows = await query
    .orderBy(sql`m.household = 'tenant'`)
    .orderBy(sql`m.role = 'resident'`)
    .orderBy('m.createdAt')
    .execute();
  return rows.map(({ userId, inviteExpiresAt, ...row }) => ({
    ...row,
    // Archived people are left out above.
    status: row.status as 'active' | 'invited',
    isYou: userId === callerUserId,
    inviteExpiresAt: inviteExpiresAt?.toISOString() ?? null,
  }));
}
