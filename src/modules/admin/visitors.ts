import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminAt } from '../../lib/access.js';
import { decodeCursor, page } from '../../lib/cursor.js';
import { societyParams } from '../../lib/schemas.js';
import { addDays, istTimestamp, today } from '../../lib/time.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';

// The gate log as the dashboard shows it: who came to which flat, how they were let in and who
// approved. Visitors only (residents walking in aren't listed), and only those the gate decided on
// (approved or denied): someone still waiting for an answer hasn't entered.
const query = z.object({
  // 'today' or a day, in India time.
  date: z.union([z.literal('today'), z.iso.date()]).default('today'),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const visitor = z.object({
  id: z.uuid(),
  inAt: z.string(),
  outAt: z.string().nullable(),
  name: z.string(),
  type: z.enum(['guest', 'delivery', 'service']),
  flat: z.string(),
  method: z.enum(['qr_pass', 'owner_approved', 'denied']),
  approvedBy: z.string(),
  guard: z.string(),
});

export const visitorRoutes: FastifyPluginAsyncZod = app => {
  const { db } = app;

  app.get(
    '/societies/:societyId/gate/visitors',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        querystring: query,
        response: {
          200: z.object({
            visitors: z.array(visitor),
            nextCursor: z.string().nullable(),
          }),
        },
      },
    },
    async request => {
      const { societyId } = request.params;
      const { date, cursor, limit } = request.query;
      const day = date === 'today' ? today() : date;
      const after = decodeCursor(cursor);
      const [, rows] = await Promise.all([
        adminAt(db, adminOf(request).id, societyId),
        db
          .selectFrom('gateEntries as e')
          .innerJoin('flats as f', 'f.id', 'e.flatId')
          .leftJoin('memberships as d', 'd.id', 'e.decidedByMemberId')
          .leftJoin('users as g', 'g.id', 'e.createdByUserId')
          .select([
            'e.id',
            'e.arrivedAt',
            'e.leftAt',
            'e.name',
            'e.kind',
            'e.status',
            'e.passId',
            'f.label as flat',
            'd.name as approvedBy',
            'g.name as guard',
          ])
          .where('e.societyId', '=', societyId)
          .where('e.type', '=', 'visitor')
          .where('e.status', 'in', ['approved', 'denied'])
          .where('e.arrivedAt', '>=', new Date(istTimestamp(day, 0)))
          .where('e.arrivedAt', '<', new Date(istTimestamp(addDays(day, 1), 0)))
          .$if(after !== null, qb =>
            qb.where(
              sql<boolean>`(e.arrived_at, e.id) < (${new Date(after?.at ?? 0)}, ${after?.id ?? ''}::uuid)`,
            ),
          )
          .orderBy('e.arrivedAt', 'desc')
          .orderBy('e.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row =>
        row.arrivedAt.toISOString(),
      );
      return {
        visitors: items.map(row => ({
          id: row.id,
          inAt: row.arrivedAt.toISOString(),
          outAt: row.leftAt?.toISOString() ?? null,
          name: row.name ?? '',
          // The dashboard has no "cab": a cab is a guest.
          type: row.kind === 'cab' || row.kind === null ? 'guest' : row.kind,
          flat: row.flat,
          method:
            row.status === 'denied'
              ? ('denied' as const)
              : row.passId
                ? ('qr_pass' as const)
                : ('owner_approved' as const),
          approvedBy: row.approvedBy ?? '',
          guard: row.guard ?? '',
        })),
        nextCursor,
      };
    },
  );

  return Promise.resolve();
};
