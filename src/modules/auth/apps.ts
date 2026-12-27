import type { FastifyRequest } from 'fastify';
import type { Database } from '../../db/database.js';
import type { App } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { adminProfile, guardProfile, residentProfile } from './profiles.js';
import type { Account } from './tokens.js';

// What differs between the apps people sign in to: who may, whether a new number can sign up, the
// role their tokens carry and the profile they get. Adding an app (the admin dashboard) is an entry
// here plus its value in the database's `app` enum.
const roles = {
  resident: 'resident',
  guard: 'guard',
  admin: 'admin',
} as const satisfies Record<App, string>;

export type Role = (typeof roles)[App];

export const roleIn = (app: App): Role => roles[app];

// Where each app runs: the resident and guard apps on phones, the admin dashboard (later) in a
// browser. A token is only accepted from its app's kind of client.
const clients = {
  resident: 'mobile',
  guard: 'mobile',
  admin: 'browser',
} as const satisfies Record<App, 'mobile' | 'browser'>;

// Browsers always send Origin on cross-site requests and Sec-Fetch-* headers (page scripts can't
// remove or forge them); the mobile apps send neither. This keeps app tokens out of browsers (and
// admin tokens, later, out of the apps); a script outside a browser can leave the headers off, so
// it narrows misuse, while the token stays the proof of who is calling.
function clientOf(request: FastifyRequest) {
  const { origin } = request.headers;
  return origin !== undefined || request.headers['sec-fetch-mode'] !== undefined
    ? 'browser'
    : 'mobile';
}

// FORBIDDEN when the request doesn't come from the kind of client the app runs on.
export function checkClient(request: FastifyRequest, app: App) {
  if (clientOf(request) !== clients[app]) {
    throw new AppError('FORBIDDEN');
  }
}

// Only residents sign up themselves; guards are added by their society or agency.
export const canSignUp = (app: App) => app === 'resident';

// Whether the user is the current admin of a society.
export async function isAdmin(db: Database, userId: string) {
  const row = await db
    .selectFrom('adminAssignments')
    .select('id')
    .where('userId', '=', userId)
    .where('endedAt', 'is', null)
    .executeTakeFirst();
  return row !== undefined;
}

// The user with this number who may sign in to the app, or undefined when there is none yet (a new
// resident). A number that isn't a guard is NOT_A_GUARD in the guard app; a turned-off account is
// ACCOUNT_DISABLED (and isn't sent a code).
export async function accountByPhone(db: Database, app: App, phone: string) {
  const user = await db
    .selectFrom('users')
    .select(['id', 'status', 'isGuard'])
    .where('phone', '=', phone)
    .where('deletedAt', 'is', null)
    .executeTakeFirst();
  if (app === 'guard' && !user?.isGuard) {
    throw new AppError('NOT_A_GUARD');
  }
  if (app === 'admin' && !(user && (await isAdmin(db, user.id)))) {
    throw new AppError('NOT_A_SOCIETY_ADMIN');
  }
  if (user?.status === 'disabled') {
    throw new AppError('ACCOUNT_DISABLED');
  }
  return user;
}

// On every request and refresh: the account if it may still use the app; null when it's gone or no longer a guard,
// ACCOUNT_DISABLED when it has been turned off.
export async function accountFor(
  db: Database,
  app: App,
  userId: string,
): Promise<Account | null> {
  const user = await db
    .selectFrom('users')
    .select(['id', 'status', 'isGuard', 'deletedAt'])
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!user || user.deletedAt || (app === 'guard' && !user.isGuard)) {
    return null;
  }
  if (app === 'admin' && !(await isAdmin(db, userId))) {
    return null;
  }
  if (user.status !== 'active') {
    throw new AppError('ACCOUNT_DISABLED');
  }
  return { id: user.id, app, role: roleIn(app) };
}

// What the app shows as "me": a resident's flats, a guard's societies, an admin's society.
export function profileFor(db: Database, app: App, userId: string) {
  if (app === 'resident') {
    return residentProfile(db, userId);
  }
  return app === 'guard' ? guardProfile(db, userId) : adminProfile(db, userId);
}
