import type { FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { App } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { accountFor, checkClient } from '../modules/auth/apps.js';
import { readToken, type Account } from '../modules/auth/tokens.js';

// Bearer access-token auth. Protected routes add `onRequest: requireResident`, `requireGuard` or
// (for every app) `requireSignedIn`. The user, their role and the app come from the verified token;
// the request must come from that app's kind of client (phone apps: no browser headers; admin,
// later: a browser), else 403 FORBIDDEN. The user is then looked up by id on every request: a
// deleted account, or one that is no longer a guard, is a 401; a turned-off one 403
// ACCOUNT_DISABLED (the apps sign out at once). A token of one app never works on another's routes.
// A missing, invalid or expired token is a 401: the apps get a new access token with their refresh
// token, and sign the person out when that fails too.
export const authPlugin = fp(
  app => {
    app.decorateRequest('account', null);
    return Promise.resolve();
  },
  { name: 'auth' },
);

function bearerToken(request: FastifyRequest) {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 && token.length <= 2000 ? token : null;
}

function requireApp(app: App | null) {
  return async (request: FastifyRequest) => {
    const token = bearerToken(request);
    const claims = token
      ? await readToken(request.server.env, token, 'access')
      : null;
    if (!claims || (app && claims.app !== app)) {
      throw new AppError('UNAUTHORIZED');
    }
    checkClient(request, claims.app);
    // One indexed read by the token's userId: still there, active and (guard app) still a guard.
    const account = await accountFor(request.server.db, claims.app, claims.id);
    if (!account) {
      throw new AppError('UNAUTHORIZED');
    }
    request.account = account;
  };
}

export const requireResident = requireApp('resident');
export const requireGuard = requireApp('guard');
export const requireAdmin = requireApp('admin');
export const requireSignedIn = requireApp(null);

// The signed-in account, on routes behind one of the hooks above.
export function accountOf(request: FastifyRequest): Account {
  if (!request.account) {
    throw new AppError('UNAUTHORIZED');
  }
  return request.account;
}

// The signed-in resident, on routes behind requireResident.
export function residentOf(request: FastifyRequest) {
  const account = accountOf(request);
  if (account.app !== 'resident') {
    throw new AppError('UNAUTHORIZED');
  }
  return account;
}

// The signed-in society admin, on routes behind requireAdmin.
export function adminOf(request: FastifyRequest) {
  const account = accountOf(request);
  if (account.app !== 'admin') {
    throw new AppError('UNAUTHORIZED');
  }
  return account;
}

// The signed-in guard, on routes behind requireGuard.
export function guardOf(request: FastifyRequest) {
  const account = accountOf(request);
  if (account.app !== 'guard') {
    throw new AppError('UNAUTHORIZED');
  }
  return account;
}
