import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminAt, flatUserIds } from '../../lib/access.js';
import { decodeCursor, page } from '../../lib/cursor.js';
import { AppError } from '../../lib/errors.js';
import { pushText } from '../../lib/push-text.js';
import {
  pageQuery,
  paged,
  societyItemParams,
  societyParams,
} from '../../lib/schemas.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';
import {
  complaintCategory,
  complaintStatus,
  photoUploadBody,
  photoUploadResponse,
} from '../complaints/schemas.js';
import type { Database } from '../../db/database.js';

// The society office's complaints: the list, and acknowledging one with an optional message for
// the resident. Moving a complaint on (in progress, resolved) comes with the builder's tools.

// The message an office step may carry.
const NOTE_MAX = 120;

const item = z.object({
  id: z.uuid(),
  category: complaintCategory,
  area: z.enum(['flat', 'common']),
  title: z.string(),
  flat: z.string(),
  raisedAt: z.string(),
  status: complaintStatus,
  // Still waiting for an answer after more than 3 days.
  overdue: z.boolean(),
  acknowledgedBy: z.string().nullable(),
  acknowledgedAt: z.string().nullable(),
  // The office's latest message to the resident.
  comment: z.string(),
});

const listQuery = pageQuery.extend({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: complaintStatus.optional(),
});

const acknowledgeBody = z.object({
  comment: z.string().trim().max(NOTE_MAX).default(''),
});

function selectItems(db: Database) {
  return db
    .selectFrom('complaints as c')
    .innerJoin('flats as f', 'f.id', 'c.flatId')
    .leftJoin('users as u', 'u.id', 'c.acknowledgedByUserId')
    .select(eb => [
      'c.id',
      'c.societyId',
      'c.flatId',
      'c.category',
      'c.area',
      'c.title',
      'c.status',
      'c.createdAt',
      'c.acknowledgedAt',
      'f.label as flat',
      'u.name as acknowledgedBy',
      sql<boolean>`c.status = 'sent' AND c.created_at < now() - interval '3 days'`.as(
        'overdue',
      ),
      eb
        .selectFrom('complaintEvents as e')
        .select('e.text')
        .whereRef('e.complaintId', '=', 'c.id')
        .where('e.source', '=', 'office')
        .where('e.text', 'is not', null)
        .orderBy('e.createdAt', 'desc')
        .orderBy('e.id', 'desc')
        .limit(1)
        .as('comment'),
    ]);
}

type Row = Awaited<
  ReturnType<ReturnType<typeof selectItems>['executeTakeFirstOrThrow']>
>;

const toItem = (row: Row) => ({
  id: row.id,
  category: row.category,
  area: row.area,
  title: row.title,
  flat: row.flat,
  raisedAt: row.createdAt.toISOString(),
  status: row.status,
  overdue: row.overdue,
  acknowledgedBy: row.acknowledgedBy,
  acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
  comment: row.comment ?? '',
});

const progressBody = z.object({
  status: z.enum(['in_progress', 'resolved']),
  comment: z.string().trim().max(NOTE_MAX).default(''),
  // Required when resolving (and only then): from POST …/complaint-photos, uploaded first.
  proofKey: z.string().max(200).optional(),
});

// Where a complaint may go next: acknowledged, then in progress, then resolved (or straight to
// resolved). A resolved complaint is closed by the resident, or reopened by them.
const NEXT = {
  in_progress: ['acknowledged'],
  resolved: ['acknowledged', 'in_progress'],
} as const;

export const complaintAdminRoutes: FastifyPluginAsyncZod = app => {
  const { db, notifier, storage } = app;

  // Newest first.
  app.get(
    '/societies/:societyId/complaints',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        querystring: listQuery,
        response: { 200: paged('complaints', item) },
      },
    },
    async request => {
      const { societyId } = request.params;
      const { status, cursor, limit } = request.query;
      const after = decodeCursor(cursor);
      const [, rows] = await Promise.all([
        adminAt(db, adminOf(request).id, societyId),
        selectItems(db)
          .where('c.societyId', '=', societyId)
          .$if(status !== undefined, qb =>
            qb.where('c.status', '=', status ?? 'sent'),
          )
          .$if(after !== null, qb =>
            qb.where(
              sql<boolean>`(c.created_at, c.id) < (${new Date(after?.at ?? 0)}, ${after?.id ?? ''}::uuid)`,
            ),
          )
          .orderBy('c.createdAt', 'desc')
          .orderBy('c.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row =>
        row.createdAt.toISOString(),
      );
      return { complaints: items.map(toItem), nextCursor };
    },
  );

  app.post(
    '/societies/:societyId/complaints/:id/acknowledge',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyItemParams,
        body: acknowledgeBody,
        response: { 200: item },
      },
    },
    async request => {
      const { societyId, id } = request.params;
      const { comment } = request.body;
      const userId = adminOf(request).id;
      await adminAt(db, userId, societyId);
      // Only a complaint nobody has answered yet; the row is locked so two clicks can't both pass.
      const done = await db.transaction().execute(async trx => {
        const current = await trx
          .selectFrom('complaints')
          .select(['id', 'flatId', 'title', 'status'])
          .where('id', '=', id)
          .where('societyId', '=', societyId)
          .forUpdate()
          .executeTakeFirst();
        if (!current) {
          throw new AppError('NOT_FOUND');
        }
        if (current.status !== 'sent') {
          throw new AppError('COMPLAINT_STATE');
        }
        await trx
          .updateTable('complaints')
          .set({
            status: 'acknowledged',
            acknowledgedByUserId: userId,
            acknowledgedAt: sql<Date>`now()`,
          })
          .where('id', '=', id)
          .execute();
        await trx
          .insertInto('complaintEvents')
          .values({
            complaintId: id,
            authorUserId: userId,
            source: 'office',
            text: comment || null,
            statusAfter: 'acknowledged',
          })
          .execute();
        return current;
      });
      // Tell the flat, in their language.
      notifier.send('resident', flatUserIds(db, done.flatId), {
        type: 'complaint_updated',
        data: { complaintId: id, flatId: done.flatId },
        text: pushText('complaintAcknowledged', {
          title: done.title,
          note: comment ? ` ${comment}` : '',
        }),
      });
      return toItem(
        await selectItems(db).where('c.id', '=', id).executeTakeFirstOrThrow(),
      );
    },
  );

  // A signed link to upload the proof photo straight to storage, before resolving.
  app.post(
    '/societies/:societyId/complaint-photos',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        body: photoUploadBody,
        response: { 200: photoUploadResponse },
      },
    },
    async request => {
      const { societyId } = request.params;
      await adminAt(db, adminOf(request).id, societyId);
      if (!storage) {
        throw new Error('File storage (R2) is not configured');
      }
      const { uploadUrl, key } = await storage.uploadLink(
        `complaints/${societyId}`,
        'image/jpeg',
        request.body.size,
      );
      return { uploadUrl, photoKey: key };
    },
  );

  // Move an acknowledged complaint on: work started, or resolved.
  app.post(
    '/societies/:societyId/complaints/:id/progress',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyItemParams,
        body: progressBody,
        response: { 200: item },
      },
    },
    async request => {
      const { societyId, id } = request.params;
      const { status, comment, proofKey } = request.body;
      const userId = adminOf(request).id;
      await adminAt(db, userId, societyId);
      // Resolving needs a proof photo from this society's folder; other steps take none.
      const proofOk =
        status === 'resolved'
          ? (proofKey?.startsWith(`complaints/${societyId}/`) ?? false)
          : proofKey === undefined;
      if (!proofOk) {
        throw new AppError('VALIDATION_FAILED', { fields: ['proofKey'] });
      }
      const done = await db.transaction().execute(async trx => {
        const current = await trx
          .selectFrom('complaints')
          .select(['id', 'flatId', 'title', 'status'])
          .where('id', '=', id)
          .where('societyId', '=', societyId)
          .forUpdate()
          .executeTakeFirst();
        if (!current) {
          throw new AppError('NOT_FOUND');
        }
        if (!(NEXT[status] as readonly string[]).includes(current.status)) {
          throw new AppError('COMPLAINT_STATE');
        }
        await trx
          .updateTable('complaints')
          .set({ status })
          .where('id', '=', id)
          .execute();
        await trx
          .insertInto('complaintEvents')
          .values({
            complaintId: id,
            authorUserId: userId,
            source: 'office',
            text: comment || null,
            statusAfter: status,
            proofKey: proofKey ?? null,
          })
          .execute();
        return current;
      });
      notifier.send('resident', flatUserIds(db, done.flatId), {
        type: 'complaint_updated',
        data: { complaintId: id, flatId: done.flatId },
        text: pushText(
          status === 'resolved' ? 'complaintResolved' : 'complaintInProgress',
          { title: done.title, note: comment ? ` ${comment}` : '' },
        ),
      });
      return toItem(
        await selectItems(db).where('c.id', '=', id).executeTakeFirstOrThrow(),
      );
    },
  );

  return Promise.resolve();
};
