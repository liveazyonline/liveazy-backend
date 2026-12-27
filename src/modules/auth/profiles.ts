import type { Database } from '../../db/database.js';
import { pendingInvites } from '../households/invites.js';

// What GET /me (resident app) and GET /guard/me (guard app) return. Shapes match the apps'
// `User` and `Guard` types in their auth-api.ts.

export async function residentProfile(db: Database, userId: string) {
  const user = await db
    .selectFrom('users')
    .select(['id', 'name', 'phone'])
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!user) {
    return null;
  }
  const flatsQuery = db
    .selectFrom('memberships as m')
    .innerJoin('flats as f', 'f.id', 'm.flatId')
    .innerJoin('societies as s', 's.id', 'm.societyId')
    .select([
      'f.id',
      'f.label as flat',
      'm.societyId',
      's.name as society',
      'm.role',
    ])
    .where('m.userId', '=', userId)
    .where('m.status', '=', 'active')
    .orderBy('s.name')
    .orderBy('f.label')
    .execute();
  const [flats, invites] = await Promise.all([
    flatsQuery,
    pendingInvites(db, userId),
  ]);
  return {
    ...user,
    flats,
    // Flats this number was added to, waiting for "Join" / "Not me".
    invites: invites.map(invite => ({
      ...invite,
      invitedBy: invite.invitedBy ?? undefined,
    })),
  };
}

export async function adminProfile(db: Database, userId: string) {
  const row = await db
    .selectFrom('adminAssignments as a')
    .innerJoin('societies as s', 's.id', 'a.societyId')
    .innerJoin('users as u', 'u.id', 'a.userId')
    .select(['u.id', 'u.name', 'u.phone', 'a.societyId', 's.name as society'])
    .where('a.userId', '=', userId)
    .where('a.endedAt', 'is', null)
    .where('u.status', '=', 'active')
    .executeTakeFirst();
  if (!row) {
    return null;
  }
  const { societyId, society, ...user } = row;
  return { ...user, society: { id: societyId, name: society } };
}

export async function guardProfile(db: Database, userId: string) {
  const guard = await db
    .selectFrom('users')
    .select(['id', 'name', 'phone'])
    .where('id', '=', userId)
    .where('isGuard', '=', true)
    .where('status', '=', 'active')
    .executeTakeFirst();
  if (!guard) {
    return null;
  }
  const societies = await db
    .selectFrom('guardAssignments as p')
    .innerJoin('societies as s', 's.id', 'p.societyId')
    .select(['p.societyId', 's.name as society'])
    .where('p.userId', '=', userId)
    .where('p.endedAt', 'is', null)
    .orderBy('s.name')
    .execute();
  return { ...guard, societies };
}
