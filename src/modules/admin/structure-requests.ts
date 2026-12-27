import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sql } from 'kysely';
import { adminAt } from '../../lib/access.js';
import { decodeCursor, page } from '../../lib/cursor.js';
import { AppError } from '../../lib/errors.js';
import type { Database } from '../../db/database.js';
import { pageQuery, paged, societyParams } from '../../lib/schemas.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';

// Requests to the LivEazy team to change the society's blocks and flats. The committee can't add
// or remove them itself, so nothing breaks for residents. The team answers (done or declined) with
// `pnpm request:answer`.

// Open requests a society may have at once (stops a stuck button from flooding the team).
const MAX_OPEN = 20;

export const structureRequest = z.object({
  id: z.uuid(),
  kind: z.enum(['add_block', 'add_flats', 'other']),
  block: z.string().nullable(),
  floors: z.number().int().nullable(),
  flatsPerFloor: z.number().int().nullable(),
  // Reserved: asking for flats in an existing block isn't offered yet.
  flatNumbers: z.array(z.string()),
  note: z.string(),
  requestedBy: z.string(),
  requestedAt: z.string(),
  status: z.enum(['sent', 'done', 'declined']),
  response: z.string().nullable(),
  resolvedAt: z.string().nullable(),
});

// A new block (name, size) or something else (say what in the note).
const newRequestBody = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('add_block'),
    block: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{1,3}$/),
    floors: z.number().int().min(1).max(60),
    flatsPerFloor: z.number().int().min(1).max(20),
    note: z.string().trim().max(500).default(''),
  }),
  z.object({
    kind: z.literal('other'),
    note: z.string().trim().min(1).max(500),
  }),
]);

export function selectRequests(db: Database) {
  return db
    .selectFrom('structureRequests as r')
    .innerJoin('users as u', 'u.id', 'r.requestedByUserId')
    .select([
      'r.id',
      'r.societyId',
      'r.kind',
      'r.block',
      'r.floors',
      'r.flatsPerFloor',
      'r.note',
      'r.status',
      'r.response',
      'r.resolvedAt',
      'r.createdAt',
      'u.name as requestedBy',
    ]);
}

type Row = Awaited<
  ReturnType<ReturnType<typeof selectRequests>['executeTakeFirstOrThrow']>
>;
export const toRequest = (row: Row) => ({
  id: row.id,
  kind: row.kind,
  block: row.block,
  floors: row.floors,
  flatsPerFloor: row.flatsPerFloor,
  flatNumbers: [],
  note: row.note,
  requestedBy: row.requestedBy,
  requestedAt: row.createdAt.toISOString(),
  status: row.status,
  response: row.response,
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
});

export const structureRequestRoutes: FastifyPluginAsyncZod = app => {
  const { db } = app;

  // Newest first.
  app.get(
    '/societies/:societyId/structure-requests',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        querystring: pageQuery,
        response: { 200: paged('requests', structureRequest) },
      },
    },
    async req => {
      const { societyId } = req.params;
      const { cursor, limit } = req.query;
      const after = decodeCursor(cursor);
      const [, rows] = await Promise.all([
        adminAt(db, adminOf(req).id, societyId),
        selectRequests(db)
          .where('r.societyId', '=', societyId)
          .$if(after !== null, qb =>
            qb.where(
              sql<boolean>`(r.created_at, r.id) < (${new Date(after?.at ?? 0)}, ${after?.id ?? ''}::uuid)`,
            ),
          )
          .orderBy('r.createdAt', 'desc')
          .orderBy('r.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row =>
        row.createdAt.toISOString(),
      );
      return { requests: items.map(toRequest), nextCursor };
    },
  );

  app.post(
    '/societies/:societyId/structure-requests',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        body: newRequestBody,
        response: { 201: structureRequest },
      },
    },
    async (req, reply) => {
      const { societyId } = req.params;
      const body = req.body;
      const userId = adminOf(req).id;
      await adminAt(db, userId, societyId);
      const id = await db.transaction().execute(async trx => {
        // One request at a time per society, so the checks below can't be raced.
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`structure:${societyId}`}))`.execute(
          trx,
        );
        const open = await trx
          .selectFrom('structureRequests')
          .select(eb => eb.fn.countAll<string>().as('count'))
          .where('societyId', '=', societyId)
          .where('status', '=', 'sent')
          .executeTakeFirstOrThrow();
        if (Number(open.count) >= MAX_OPEN) {
          throw new AppError('TOO_MANY_OPEN_REQUESTS');
        }
        if (body.kind === 'add_block') {
          const [block, asked] = await Promise.all([
            trx
              .selectFrom('blocks')
              .select('id')
              .where('societyId', '=', societyId)
              .where(sql<boolean>`upper(name) = ${body.block}`)
              .executeTakeFirst(),
            trx
              .selectFrom('structureRequests')
              .select('id')
              .where('societyId', '=', societyId)
              .where('status', '=', 'sent')
              .where('block', '=', body.block)
              .executeTakeFirst(),
          ]);
          if (block ?? asked) {
            throw new AppError('BLOCK_TAKEN');
          }
        }
        const row = await trx
          .insertInto('structureRequests')
          .values({
            societyId,
            requestedByUserId: userId,
            kind: body.kind,
            block: body.kind === 'add_block' ? body.block : null,
            floors: body.kind === 'add_block' ? body.floors : null,
            flatsPerFloor:
              body.kind === 'add_block' ? body.flatsPerFloor : null,
            note: body.note,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return row.id;
      });
      return reply
        .status(201)
        .send(
          toRequest(
            await selectRequests(db)
              .where('r.id', '=', id)
              .executeTakeFirstOrThrow(),
          ),
        );
    },
  );

  return Promise.resolve();
};
