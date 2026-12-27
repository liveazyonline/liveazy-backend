import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { App } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { pickLanguage } from '../../lib/language.js';
import { accountOf, requireSignedIn } from '../../plugins/auth.js';
import {
  accountByPhone,
  canSignUp,
  checkClient,
  profileFor,
  roleIn,
} from './apps.js';
import { requestOtp, verifyOtp } from './otp.js';
import {
  accessTokenResponse,
  loginResponse,
  meResponse,
  otpRequestBody,
  otpRequestResponse,
  refreshBody,
  signInResponse,
  updateProfileBody,
  verifyBody,
} from './schemas.js';
import { issueTokens, refreshAccessToken } from './tokens.js';

// Sign-in for every app (resident, guard; the admin dashboard later), the same flow for all:
// login (sends the code to a registered number) → otp/verify (signs up when `signUp` is sent;
// sign-up and resending use otp/request) → tokens. The body names the app; from then on the
// tokens carry it (with the user and their role), and protected routes read it from there.
// Per-app rules (who may sign in, sign-up, role, profile) are in apps.ts.
export const authRoutes: FastifyPluginAsyncZod = app => {
  const { db, env, otpSender } = app;
  // Unauthenticated endpoints get a tighter per-IP limit on top of the per-number limits.
  const strict = { rateLimit: { max: 20, timeWindow: '1 minute' } };

  const sendOtp = (
    request: FastifyRequest,
    input: { app: App; phone: string; channel: 'whatsapp' | 'sms' },
  ) =>
    requestOtp(
      { db, env, sender: otpSender },
      {
        ...input,
        language: pickLanguage(request.headers['accept-language']),
        ip: request.ip,
      },
    );

  // "Continue" on the phone screen, in one request: a registered number is sent its code right
  // away; a new one goes to sign-up (resident app; the guard app answers NOT_A_GUARD).
  app.post(
    '/auth/login',
    {
      config: strict,
      schema: { body: otpRequestBody, response: { 200: loginResponse } },
    },
    async request => {
      const { app: signInApp, phone } = request.body;
      checkClient(request, signInApp);
      if (!(await accountByPhone(db, signInApp, phone))) {
        return {
          nextStep: 'REGISTRATION' as const,
          registered: false as const,
        };
      }
      const { resendAfterSeconds } = await sendOtp(request, request.body);
      return {
        nextStep: 'OTP_CHALLENGE' as const,
        registered: true as const,
        resendAfterSeconds,
      };
    },
  );

  // Resending, and sign-up after the name.
  app.post(
    '/auth/otp/request',
    {
      config: strict,
      schema: { body: otpRequestBody, response: { 200: otpRequestResponse } },
    },
    async request => {
      checkClient(request, request.body.app);
      await accountByPhone(db, request.body.app, request.body.phone);
      return sendOtp(request, request.body);
    },
  );

  app.post(
    '/auth/otp/verify',
    {
      config: strict,
      schema: { body: verifyBody, response: { 200: signInResponse } },
    },
    async request => {
      const { app: signInApp, phone, otp, signUp } = request.body;
      checkClient(request, signInApp);
      if (signUp && !canSignUp(signInApp)) {
        throw new AppError('VALIDATION_FAILED', { fields: ['signUp'] });
      }
      const existing = await accountByPhone(db, signInApp, phone);
      // Checked before the code is used up, so a wrong path doesn't waste it.
      if (!existing && !signUp) {
        throw new AppError('NO_ACCOUNT');
      }
      await verifyOtp({ db, env }, { app: signInApp, phone, code: otp });

      const userId =
        signInApp === 'resident'
          ? await residentAccount(phone, existing?.id, signUp?.name)
          : (existing?.id ?? '');
      const tokens = await issueTokens(env, {
        id: userId,
        app: signInApp,
        role: roleIn(signInApp),
      });
      const user = await profileFor(db, signInApp, userId);
      if (!user) {
        throw new AppError('INTERNAL');
      }
      request.log.info(
        { userId, app: signInApp, signUp: !existing },
        'Signed in',
      );
      return { ...tokens, user };
    },
  );

  // A resident after a verified code: their account, created on sign-up. Flats they were invited
  // to come back as `invites` to accept (households/invites.ts); nothing is joined automatically.
  const residentAccount = async (
    phone: string,
    existingId: string | undefined,
    name: string | undefined,
  ) =>
    existingId ??
    (
      await db
        .insertInto('users')
        .values({ name: name ?? '', phone })
        // Two sign-ups racing for one number: the second gets the first's account.
        .onConflict(oc =>
          oc
            .column('phone')
            .where('deletedAt', 'is', null)
            .doUpdateSet(eb => ({ phone: eb.ref('excluded.phone') })),
        )
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

  // The app comes from the refresh token itself.
  app.post(
    '/auth/refresh',
    { schema: { body: refreshBody, response: { 200: accessTokenResponse } } },
    request =>
      refreshAccessToken(db, env, request.body.refreshToken, app => {
        checkClient(request, app);
      }),
  );

  // The signed-in app's profile: a resident's flats, a guard's societies.
  app.get(
    '/me',
    { onRequest: requireSignedIn, schema: { response: { 200: meResponse } } },
    async request => {
      const account = accountOf(request);
      const user = await profileFor(db, account.app, account.id);
      if (!user) {
        throw new AppError('UNAUTHORIZED');
      }
      return user;
    },
  );

  app.patch(
    '/me',
    {
      onRequest: requireSignedIn,
      schema: { body: updateProfileBody, response: { 200: meResponse } },
    },
    async request => {
      const account = accountOf(request);
      await db
        .updateTable('users')
        .set({ name: request.body.name })
        .where('id', '=', account.id)
        .execute();
      const user = await profileFor(db, account.app, account.id);
      if (!user) {
        throw new AppError('UNAUTHORIZED');
      }
      return user;
    },
  );

  return Promise.resolve();
};
