import { errors, jwtVerify, SignJWT } from 'jose';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import type { App } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { accountFor, roleIn, type Role } from './apps.js';

// Access and refresh tokens are JWTs (HS256, JWT_SECRET); nothing about them is stored. Claims:
//   userId  the user
//   role    their role in the app ('resident' | 'guard'), fixed at sign-in
//   app     the app signed in to: a token of one app never works on another's routes
//   kind    'access' (sent with every request, minutes) or 'refresh' (gets new access tokens, days)
//   exp     when it expires (the standard JWT claim, checked on every read)
// Protected routes take app and role from a valid access token and check by its userId that the
// account still exists and is active (plugins/auth.ts); refresh checks the same. What a user may
// reach (flats, societies) is always checked against the database by each route. The refresh token is never
// renewed, so people sign in again REFRESH_TOKEN_TTL_DAYS after an OTP.

type TokenKind = 'access' | 'refresh';

// The signed-in user, as the access token says.
export type Account = { id: string; app: App; role: Role };

export type TokenClaims = Account & {
  // Seconds since the epoch.
  expiresAt: number;
};

const ISSUER = 'liveazy';
const ALGORITHM = 'HS256';
const APPS: readonly string[] = ['resident', 'guard', 'admin'] satisfies App[];

const nowSeconds = () => Math.floor(Date.now() / 1000);
const keyOf = (env: Env) => new TextEncoder().encode(env.JWT_SECRET);

function sign(env: Env, kind: TokenKind, account: Account, expiresAt: number) {
  return new SignJWT({
    userId: account.id,
    role: account.role,
    app: account.app,
    kind,
  })
    .setProtectedHeader({ alg: ALGORITHM, typ: 'JWT' })
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(keyOf(env));
}

// After a verified OTP.
export async function issueTokens(env: Env, account: Account) {
  const days =
    account.app === 'admin'
      ? env.ADMIN_REFRESH_TOKEN_TTL_DAYS
      : env.REFRESH_TOKEN_TTL_DAYS;
  const refreshExpiresAt = nowSeconds() + days * 86_400;
  const [accessToken, refreshToken] = await Promise.all([
    issueAccessToken(env, account, refreshExpiresAt),
    sign(env, 'refresh', account, refreshExpiresAt),
  ]);
  return { accessToken, refreshToken };
}

// An access token never outlives the refresh token it came from.
function issueAccessToken(
  env: Env,
  account: Account,
  refreshExpiresAt: number,
) {
  const expiresAt = Math.min(
    nowSeconds() + env.ACCESS_TOKEN_TTL_MINUTES * 60,
    refreshExpiresAt,
  );
  return sign(env, 'access', account, expiresAt);
}

// The claims of a well-signed, unexpired token of this kind, or null.
export async function readToken(
  env: Env,
  token: string,
  kind: TokenKind,
): Promise<TokenClaims | null> {
  try {
    const { payload } = await jwtVerify(token, keyOf(env), {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
    });
    const { userId, app, role, exp } = payload;
    if (
      payload.kind !== kind ||
      typeof userId !== 'string' ||
      typeof app !== 'string' ||
      !APPS.includes(app) ||
      role !== roleIn(app as App) ||
      typeof exp !== 'number'
    ) {
      return null;
    }
    return {
      id: userId,
      app: app as App,
      role: roleIn(app as App),
      expiresAt: exp,
    };
  } catch (error) {
    if (error instanceof errors.JOSEError) {
      return null;
    }
    throw error;
  }
}

// POST /auth/refresh: a new access token for a valid refresh token, if the account may still use
// that app (ACCOUNT_DISABLED when turned off). The refresh token is kept as is, so its expiry (and
// the next sign-in) doesn't move.
export async function refreshAccessToken(
  db: Database,
  env: Env,
  refreshToken: string,
  // Throws when the request may not use the token's app (wrong kind of client).
  checkApp: (app: App) => void,
) {
  const claims = await readToken(env, refreshToken, 'refresh');
  if (claims) {
    checkApp(claims.app);
  }
  const account = claims ? await accountFor(db, claims.app, claims.id) : null;
  if (!claims || !account) {
    throw new AppError('UNAUTHORIZED');
  }
  return {
    accessToken: await issueAccessToken(env, account, claims.expiresAt),
  };
}
