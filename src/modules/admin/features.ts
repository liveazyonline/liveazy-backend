import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminAt } from '../../lib/access.js';
import { societyParams } from '../../lib/schemas.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';

// Feature switches: which parts of the dashboard (and apps) a society uses. Only the features that
// are turned OFF are stored (disabled_features); turning one on deletes its row.
export const FEATURES = [
  'dues',
  'expenses',
  'gate',
  'complaints',
  'notices',
  'amenities',
  'flats',
  'guards',
] as const;

const flags = z.object(
  Object.fromEntries(FEATURES.map(key => [key, z.boolean()])) as Record<
    (typeof FEATURES)[number],
    z.ZodBoolean
  >,
);

const changes = flags
  .partial()
  .strict()
  .refine(value => Object.keys(value).length > 0);

const allOn = () =>
  Object.fromEntries(FEATURES.map(key => [key, true])) as z.infer<typeof flags>;

export const featureRoutes: FastifyPluginAsyncZod = app => {
  const { db } = app;
  const path = '/societies/:societyId/settings/features';

  const read = async (societyId: string) => {
    const rows = await db
      .selectFrom('disabledFeatures')
      .select('feature')
      .where('societyId', '=', societyId)
      .execute();
    const result = allOn();
    for (const { feature } of rows) {
      if ((FEATURES as readonly string[]).includes(feature)) {
        result[feature as (typeof FEATURES)[number]] = false;
      }
    }
    return result;
  };

  app.get(
    path,
    {
      onRequest: requireAdmin,
      schema: { params: societyParams, response: { 200: flags } },
    },
    async request => {
      const { societyId } = request.params;
      const [, result] = await Promise.all([
        adminAt(db, adminOf(request).id, societyId),
        read(societyId),
      ]);
      return result;
    },
  );

  app.patch(
    path,
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        body: changes,
        response: { 200: flags },
      },
    },
    async request => {
      const { societyId } = request.params;
      await adminAt(db, adminOf(request).id, societyId);
      const off = Object.entries(request.body)
        .filter(([, on]) => !on)
        .map(([feature]) => feature);
      const on = Object.entries(request.body)
        .filter(([, value]) => value)
        .map(([feature]) => feature);
      await db.transaction().execute(async trx => {
        if (off.length > 0) {
          await trx
            .insertInto('disabledFeatures')
            .values(off.map(feature => ({ societyId, feature })))
            .onConflict(oc => oc.doNothing())
            .execute();
        }
        if (on.length > 0) {
          await trx
            .deleteFrom('disabledFeatures')
            .where('societyId', '=', societyId)
            .where('feature', 'in', on)
            .execute();
        }
      });
      return read(societyId);
    },
  );

  return Promise.resolve();
};
