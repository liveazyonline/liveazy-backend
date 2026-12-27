import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { decodeCursor, page } from '../../lib/cursor.js';
import { AppError } from '../../lib/errors.js';
import { flatItemParams, flatParams, pageQuery } from '../../lib/schemas.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import { callerIn } from '../households/members.js';
import {
  noticeSchema,
  noticesCursorAt,
  noticesPage,
  unreadCountResponse,
} from './schemas.js';

// Notices tab: the society's notices for a flat, important ones first, then newest. A notice is
// for the flat's block (or everyone when it names no block) and is gone after its expireAt. Read
// state is per user, and only the last NEW_DAYS days can be unread.
const NEW_DAYS = 7;

export const noticeRoutes: FastifyPluginAsyncZod = app => {
  const { db, files } = app;

  // The notices this flat may see: its society's, not expired, for its block or for everyone.
  // The join to the flat is also what limits the read to that flat's society.
  const visibleTo = (flatId: string) =>
    db
      .selectFrom('notices as u')
      .innerJoin('flats as f', join =>
        join.onRef('f.societyId', '=', 'u.societyId').on('f.id', '=', flatId),
      )
      .where('u.expireAt', '>', sql<Date>`now()`)
      .where(
        sql<boolean>`(cardinality(u.block_ids) = 0 OR f.block_id = ANY(u.block_ids))`,
      );

  const withReads = (flatId: string, userId: string) =>
    visibleTo(flatId)
      .leftJoin('noticeReads as r', join =>
        join.onRef('r.noticeId', '=', 'u.id').on('r.userId', '=', userId),
      )
      .select([
        'u.id',
        'u.priority',
        'u.title',
        'u.body',
        'u.postedAt',
        'u.expireAt',
        'r.readAt',
      ]);

  type Row = Awaited<
    ReturnType<ReturnType<typeof withReads>['execute']>
  >[number];

  // Images are stored at display size for now; thumbUrl and url point at the same file until the
  // server resizes them.
  const withImages = async (rows: Row[]) => {
    const images = rows.length
      ? await db
          .selectFrom('noticeImages')
          .select(['id', 'noticeId', 'fileKey'])
          .where(
            'noticeId',
            'in',
            rows.map(row => row.id),
          )
          .orderBy('position')
          .execute()
      : [];
    const byNotice = Map.groupBy(images, image => image.noticeId);
    const newSince = Date.now() - NEW_DAYS * 24 * 60 * 60 * 1000;
    return rows.map(row => ({
      id: row.id,
      priority: row.priority,
      title: row.title,
      body: row.body,
      postedAt: row.postedAt.toISOString(),
      expireAt: row.expireAt.toISOString(),
      read: row.readAt !== null || row.postedAt.getTime() < newSince,
      images: (byNotice.get(row.id) ?? []).map(image => {
        const url = files.url(image.fileKey);
        return { id: image.id, thumbUrl: url, url };
      }),
    }));
  };

  // The notice, if this flat may see it (read alongside the membership check).
  const noticeFor = async (userId: string, flatId: string, id: string) => {
    const [, row] = await Promise.all([
      callerIn(db, userId, flatId),
      withReads(flatId, userId).where('u.id', '=', id).executeTakeFirst(),
    ]);
    if (!row) {
      throw new AppError('NOT_FOUND');
    }
    return row;
  };

  app.get(
    '/flats/:flatId/notices',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        querystring: pageQuery,
        response: { 200: noticesPage },
      },
    },
    async request => {
      const { id: userId } = residentOf(request);
      const { flatId } = request.params;
      const { limit, cursor } = request.query;
      const after = decodeCursor(cursor, noticesCursorAt);
      let query = withReads(flatId, userId);
      if (after) {
        const split = after.at.indexOf('|');
        const priority = after.at.slice(0, split) as 'normal' | 'important';
        const postedAt = after.at.slice(split + 1);
        query = query.where(eb =>
          eb(
            eb.refTuple('u.priority', 'u.postedAt', 'u.id'),
            '<',
            eb.tuple(priority, new Date(postedAt), after.id),
          ),
        );
      }
      const [, rows] = await Promise.all([
        callerIn(db, userId, flatId),
        query
          .orderBy('u.priority', 'desc')
          .orderBy('u.postedAt', 'desc')
          .orderBy('u.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(
        rows,
        limit,
        row => `${row.priority}|${row.postedAt.toISOString()}`,
      );
      return { notices: await withImages(items), nextCursor };
    },
  );

  app.get(
    '/flats/:flatId/notices/unread-count',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        response: { 200: unreadCountResponse },
      },
    },
    async request => {
      const { id: userId } = residentOf(request);
      const { flatId } = request.params;
      const [, { count }] = await Promise.all([
        callerIn(db, userId, flatId),
        visibleTo(flatId)
          .leftJoin('noticeReads as r', join =>
            join.onRef('r.noticeId', '=', 'u.id').on('r.userId', '=', userId),
          )
          .select(eb => eb.fn.countAll<string>().as('count'))
          .where('r.readAt', 'is', null)
          .where(
            'u.postedAt',
            '>',
            sql<Date>`now() - make_interval(days => ${NEW_DAYS})`,
          )
          .executeTakeFirstOrThrow(),
      ]);
      return { count: Number(count) };
    },
  );

  app.get(
    '/flats/:flatId/notices/:id',
    {
      onRequest: requireResident,
      schema: { params: flatItemParams, response: { 200: noticeSchema } },
    },
    async request => {
      const { flatId, id } = request.params;
      const row = await noticeFor(residentOf(request).id, flatId, id);
      const [notice] = await withImages([row]);
      return notice ?? Promise.reject(new AppError('NOT_FOUND'));
    },
  );

  app.post(
    '/flats/:flatId/notices/:id/read',
    { onRequest: requireResident, schema: { params: flatItemParams } },
    async (request, reply) => {
      const { id: userId } = residentOf(request);
      const row = await noticeFor(
        userId,
        request.params.flatId,
        request.params.id,
      );
      await db
        .insertInto('noticeReads')
        .values({ userId, noticeId: row.id })
        .onConflict(oc => oc.columns(['userId', 'noticeId']).doNothing())
        .execute();
      return reply.status(204).send();
    },
  );

  // Marks what could show as unread (this flat's, recent, not opened yet) as read.
  app.post(
    '/flats/:flatId/notices/read-all',
    { onRequest: requireResident, schema: { params: flatParams } },
    async (request, reply) => {
      const { id: userId } = residentOf(request);
      const { flatId } = request.params;
      await callerIn(db, userId, flatId);
      await db
        .insertInto('noticeReads')
        .columns(['userId', 'noticeId'])
        .expression(
          visibleTo(flatId)
            .select([sql<string>`${userId}::uuid`.as('userId'), 'u.id'])
            .where(
              'u.postedAt',
              '>',
              sql<Date>`now() - make_interval(days => ${NEW_DAYS})`,
            ),
        )
        .onConflict(oc => oc.columns(['userId', 'noticeId']).doNothing())
        .execute();
      return reply.status(204).send();
    },
  );

  return Promise.resolve();
};
