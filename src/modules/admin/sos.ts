import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminAt, flatUserIds, guardUserIds } from '../../lib/access.js';
import { decodeCursor, page } from '../../lib/cursor.js';
import { AppError } from '../../lib/errors.js';
import { pushText } from '../../lib/push-text.js';
import { societyItemParams, societyParams } from '../../lib/schemas.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';
import { sql } from 'kysely';
import type { Database } from '../../db/database.js';

// SOS alerts as the dashboard shows them, and closing one.
const status = z.enum(['active', 'resolved', 'false_alarm']);

export const sosAlert = z.object({
  id: z.uuid(),
  raisedAt: z.string(),
  flat: z.string(),
  // The resident app has no SOS note yet.
  note: z.string(),
  // Seconds from raised until a guard answered (or until it was closed; still counting while open).
  ackSeconds: z.number().int(),
  firstResponder: z.string(),
  status,
  resolvedBy: z.string().optional(),
});

const query = z.object({
  status: status.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export function selectSos(db: Database) {
  return db
    .selectFrom('sosEvents as s')
    .innerJoin('flats as f', 'f.id', 's.flatId')
    .leftJoin('users as g', 'g.id', 's.acknowledgedByUserId')
    .leftJoin('users as r', 'r.id', 's.resolvedByUserId')
    .select([
      's.id',
      's.raisedAt',
      's.acknowledgedAt',
      's.cancelledAt',
      's.resolvedAt',
      's.flatId',
      's.societyId',
      'f.label as flat',
      'g.name as guard',
      'r.name as resolver',
    ]);
}

type Row = Awaited<
  ReturnType<ReturnType<typeof selectSos>['executeTakeFirstOrThrow']>
>;

export function toAlert(row: Row) {
  const end =
    row.acknowledgedAt ?? row.resolvedAt ?? row.cancelledAt ?? new Date();
  return {
    id: row.id,
    raisedAt: row.raisedAt.toISOString(),
    flat: row.flat,
    note: '',
    ackSeconds: Math.max(
      0,
      Math.floor((end.getTime() - row.raisedAt.getTime()) / 1000),
    ),
    firstResponder: row.guard ?? '',
    status: row.cancelledAt
      ? ('false_alarm' as const)
      : row.resolvedAt
        ? ('resolved' as const)
        : ('active' as const),
    ...(row.resolver ? { resolvedBy: row.resolver } : {}),
  };
}

export const sosAdminRoutes: FastifyPluginAsyncZod = app => {
  const { db, notifier } = app;

  app.get(
    '/societies/:societyId/sos',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        querystring: query,
        response: {
          200: z.object({
            alerts: z.array(sosAlert),
            nextCursor: z.string().nullable(),
          }),
        },
      },
    },
    async request => {
      const { societyId } = request.params;
      const { status: wanted, cursor, limit } = request.query;
      const after = decodeCursor(cursor);
      const [, rows] = await Promise.all([
        adminAt(db, adminOf(request).id, societyId),
        selectSos(db)
          .where('s.societyId', '=', societyId)
          .$if(wanted === 'active', qb =>
            qb
              .where('s.cancelledAt', 'is', null)
              .where('s.resolvedAt', 'is', null),
          )
          .$if(wanted === 'resolved', qb =>
            qb
              .where('s.cancelledAt', 'is', null)
              .where('s.resolvedAt', 'is not', null),
          )
          .$if(wanted === 'false_alarm', qb =>
            qb.where('s.cancelledAt', 'is not', null),
          )
          .$if(after !== null, qb =>
            qb.where(
              sql<boolean>`(s.raised_at, s.id) < (${new Date(after?.at ?? 0)}, ${after?.id ?? ''}::uuid)`,
            ),
          )
          .orderBy('s.raisedAt', 'desc')
          .orderBy('s.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row =>
        row.raisedAt.toISOString(),
      );
      return { alerts: items.map(toAlert), nextCursor };
    },
  );

  app.post(
    '/societies/:societyId/sos/:id/resolve',
    {
      onRequest: requireAdmin,
      schema: { params: societyItemParams, response: { 200: sosAlert } },
    },
    async request => {
      const { societyId, id } = request.params;
      const userId = adminOf(request).id;
      await adminAt(db, userId, societyId);
      const closed = await db
        .updateTable('sosEvents')
        .set({ resolvedAt: sql<Date>`now()`, resolvedByUserId: userId })
        .where('id', '=', id)
        .where('societyId', '=', societyId)
        .where('resolvedAt', 'is', null)
        .where('cancelledAt', 'is', null)
        .returning('id')
        .executeTakeFirst();
      const row = await selectSos(db)
        .where('s.id', '=', id)
        .where('s.societyId', '=', societyId)
        .executeTakeFirst();
      if (!row) {
        throw new AppError('NOT_FOUND');
      }
      if (!closed) {
        throw new AppError('SOS_NOT_ACTIVE');
      }
      // Tell the flat and the guards it is over.
      const push = {
        type: 'sos_resolved' as const,
        data: { sosId: row.id, flatId: row.flatId },
        text: pushText('sosResolved', { flat: row.flat }),
      };
      notifier.send('resident', flatUserIds(db, row.flatId), push);
      notifier.send('guard', guardUserIds(db, societyId), push);
      return toAlert(row);
    },
  );

  return Promise.resolve();
};
