import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminAt } from '../../lib/access.js';
import { AppError } from '../../lib/errors.js';
import { societyParams } from '../../lib/schemas.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';
import { amenityAdminRoutes } from './amenities.js';
import { billingRoutes } from './billing.js';
import { duesAdminRoutes } from './dues.js';
import { complaintAdminRoutes } from './complaints.js';
import { featureRoutes } from './features.js';
import { sosAdminRoutes } from './sos.js';
import { overviewRoutes } from './overview.js';
import { structureRequestRoutes } from './structure-requests.js';
import { visitorRoutes } from './visitors.js';

// The society admin's web dashboard, mounted at /admin. Every route is under
// /admin/societies/{societyId}: the access check (is this person that society's admin?) runs
// beside the read, and a society that isn't theirs is FORBIDDEN.

const societyResponse = z.object({
  id: z.uuid(),
  name: z.string(),
  // The first letters of the name, for the dashboard's header badge ("Sunrise Heights" → "SH").
  shortCode: z.string(),
  blockCount: z.number().int(),
  flatCount: z.number().int(),
});

export function shortCode(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(word => word.charAt(0).toUpperCase())
    .join('');
}

export const adminRoutes: FastifyPluginAsyncZod = async app => {
  const { db } = app;

  app.get(
    '/societies/:societyId',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        response: { 200: societyResponse },
      },
    },
    async request => {
      const { societyId } = request.params;
      const [, society, blocks, flats] = await Promise.all([
        adminAt(db, adminOf(request).id, societyId),
        db
          .selectFrom('societies')
          .select(['id', 'name'])
          .where('id', '=', societyId)
          .executeTakeFirst(),
        db
          .selectFrom('blocks')
          .select(eb => eb.fn.countAll<string>().as('count'))
          .where('societyId', '=', societyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom('flats')
          .select(eb => eb.fn.countAll<string>().as('count'))
          .where('societyId', '=', societyId)
          .executeTakeFirstOrThrow(),
      ]);
      if (!society) {
        throw new AppError('NOT_FOUND');
      }
      return {
        ...society,
        shortCode: shortCode(society.name),
        blockCount: Number(blocks.count),
        flatCount: Number(flats.count),
      };
    },
  );

  await app.register(featureRoutes);
  await app.register(amenityAdminRoutes);
  await app.register(complaintAdminRoutes);
  await app.register(structureRequestRoutes);
  await app.register(overviewRoutes);
  await app.register(visitorRoutes);
  await app.register(sosAdminRoutes);
  await app.register(billingRoutes);
  await app.register(duesAdminRoutes);
};
