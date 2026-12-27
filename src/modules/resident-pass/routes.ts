import { randomBytes } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { flatParams } from '../../lib/schemas.js';
import { newSecret, TOTP } from '../../lib/totp.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import { callerIn } from '../households/members.js';
import { residentPassResponse } from './schemas.js';

// My resident pass: the seed of the rotating QR (LIVEAZY-RESIDENT:<residentId>:<code>). The app
// keeps the secret in the keychain and makes codes offline.
//   GET   returns the pass, making it the first time (safe to repeat, a second phone gets the same).
//   POST …/reset  makes a new secret (a lost phone): old QRs stop working.
export const residentPassRoutes: FastifyPluginAsyncZod = app => {
  const { db } = app;

  const newPass = () => ({
    residentId: randomBytes(12).toString('hex'),
    secret: newSecret(),
    lastCounter: '0',
  });

  const respond = (pass: { residentId: string; secret: string }) => ({
    residentId: pass.residentId,
    secret: pass.secret,
    ...TOTP,
    serverTime: Math.floor(Date.now() / 1000),
  });

  app.get(
    '/flats/:flatId/resident-pass',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        response: { 200: residentPassResponse },
      },
    },
    async request => {
      const caller = await callerIn(
        db,
        residentOf(request).id,
        request.params.flatId,
      );
      await db
        .insertInto('residentPasses')
        .values({ memberId: caller.memberId, ...newPass() })
        .onConflict(oc => oc.column('memberId').doNothing())
        .execute();
      const pass = await db
        .selectFrom('residentPasses')
        .select(['residentId', 'secret'])
        .where('memberId', '=', caller.memberId)
        .executeTakeFirstOrThrow();
      return respond(pass);
    },
  );

  app.post(
    '/flats/:flatId/resident-pass/reset',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        response: { 200: residentPassResponse },
      },
    },
    async request => {
      const caller = await callerIn(
        db,
        residentOf(request).id,
        request.params.flatId,
      );
      const pass = newPass();
      await db
        .insertInto('residentPasses')
        .values({ memberId: caller.memberId, ...pass })
        .onConflict(oc =>
          oc.column('memberId').doUpdateSet({ ...pass, lastUsedAt: null }),
        )
        .execute();
      return respond(pass);
    },
  );

  return Promise.resolve();
};
