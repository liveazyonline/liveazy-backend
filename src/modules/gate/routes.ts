import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { flatUserIds, guardAt } from '../../lib/access.js';
import { decodeCursor, page } from '../../lib/cursor.js';
import { AppError } from '../../lib/errors.js';
import { pushText } from '../../lib/push-text.js';
import {
  clientBody,
  societyItemParams,
  societyParams,
} from '../../lib/schemas.js';
import { istTimestamp, today } from '../../lib/time.js';
import { containsPattern } from '../../lib/sql.js';
import { compactPlate } from '../../lib/vehicle-number.js';
import { guardOf, requireGuard } from '../../plugins/auth.js';
import {
  activeSosQuery,
  activeSosResponse,
  sosSchema,
} from '../sos/schemas.js';
import { selectSos, sosById } from '../sos/sos.js';
import {
  addVisitorEntry,
  entryById,
  feedEntryById,
  selectEntries,
  selectEntryFeed,
  toEntry,
  toFeedEntries,
} from './entries.js';
import { admitPass, checkPass } from './passes.js';
import {
  admitParams,
  entriesPage,
  entryFeedQuery,
  guardEntrySchema,
  guardVisitorEntrySchema,
  flatSearchQuery,
  flatSearchResponse,
  newEntryBody,
  passCheckBody,
  passCheckResponse,
  photoUploadBody,
  photoUploadResponse,
  vehicleCheckBody,
  vehicleCheckResponse,
} from './schemas.js';

// Guard app (mounted under /guard): the Gate tab and Log, adding a visitor, checking passes and
// plates, SOS alarms. A guard reaches a society's data only while assigned there.

export const gateRoutes: FastifyPluginAsyncZod = app => {
  const { db, storage, notifier } = app;

  // The society's entry, read alongside the guard's assignment check.
  const entryForGuard = async (
    userId: string,
    societyId: string,
    entryId: string,
  ) => {
    const [, entry] = await Promise.all([
      guardAt(db, userId, societyId),
      db
        .selectFrom('gateEntries')
        .select(['id', 'societyId'])
        .where('id', '=', entryId)
        .where('societyId', '=', societyId)
        .where('type', '=', 'visitor')
        .executeTakeFirst(),
    ]);
    if (!entry) {
      throw new AppError('NOT_FOUND');
    }
    return entry;
  };

  // The one entries list, visitors and residents, newest first: the Gate tab (`hours=2`, polled
  // every few seconds) and the Log tab (`from` / `to`, search, filters). One indexed range scan,
  // keyset pagination.
  app.get(
    '/societies/:societyId/entries',
    {
      onRequest: requireGuard,
      schema: {
        params: societyParams,
        querystring: entryFeedQuery,
        response: { 200: entriesPage },
      },
    },
    async request => {
      const { societyId } = request.params;
      const { limit, cursor, ...filters } = request.query;
      const [, rows] = await Promise.all([
        guardAt(db, guardOf(request).id, societyId),
        selectEntryFeed(db, societyId, {
          ...filters,
          after: decodeCursor(cursor),
        })
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row =>
        row.arrivedAt.toISOString(),
      );
      return {
        entries: await toFeedEntries(storage, items),
        nextCursor,
        serverTime: new Date().toISOString(),
      };
    },
  );

  // A visitor at the gate: saved as waiting, and everyone in the flat is asked. A retry with the
  // same clientId returns the first entry.
  app.post(
    '/societies/:societyId/entries',
    {
      onRequest: requireGuard,
      schema: {
        params: societyParams,
        body: newEntryBody,
        response: { 201: guardVisitorEntrySchema },
      },
    },
    async (request, reply) => {
      const { societyId } = request.params;
      const { id: guardId } = guardOf(request);
      await guardAt(db, guardId, societyId);
      const { entry, created, flatId } = await addVisitorEntry(db, storage, {
        ...request.body,
        societyId,
        guardId,
      });
      if (created && flatId) {
        notifier.send('resident', flatUserIds(db, flatId), {
          type: 'visitor_request',
          data: { entryId: entry.id, flatId },
          urgent: true,
          text: pushText('visitorRequest', {
            name: entry.name,
            flat: entry.flat,
          }),
        });
      }
      return reply.status(201).send(entry);
    },
  );

  // A signed link for the guard app to upload a visitor's photo straight to R2, before adding the
  // entry. The API never receives the file.
  app.post(
    '/societies/:societyId/visitor-photos',
    {
      onRequest: requireGuard,
      schema: {
        params: societyParams,
        body: photoUploadBody,
        response: { 200: photoUploadResponse },
      },
    },
    async request => {
      const { societyId } = request.params;
      await guardAt(db, guardOf(request).id, societyId);
      if (!storage) {
        throw new Error('File storage (R2) is not configured');
      }
      const { uploadUrl, key } = await storage.uploadLink(
        `visitors/${societyId}`,
        'image/jpeg',
        request.body.size,
      );
      return { uploadUrl, photoKey: key };
    },
  );

  // What a scanned QR or typed code is. Does not let anyone in. Rate-limited per guard, so codes
  // can't be guessed.
  app.post(
    '/societies/:societyId/passes/check',
    {
      onRequest: requireGuard,
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: request => request.headers.authorization ?? request.ip,
        },
      },
      schema: {
        params: societyParams,
        body: passCheckBody,
        response: { 200: passCheckResponse },
      },
    },
    async request => {
      const { societyId } = request.params;
      await guardAt(db, guardOf(request).id, societyId);
      return checkPass(db, societyId, request.body);
    },
  );

  // Lets an allowed pass holder in. A visitor gets an approved entry and the pass is used up;
  // a resident walking in gets a resident entry (and nobody is notified).
  app.post(
    '/societies/:societyId/passes/:passId/admit',
    {
      onRequest: requireGuard,
      schema: {
        params: admitParams,
        body: clientBody,
        response: { 200: guardEntrySchema },
      },
    },
    async request => {
      const { societyId, passId } = request.params;
      const { id: guardId } = guardOf(request);
      await guardAt(db, guardId, societyId);
      const admitted = await admitPass(db, {
        societyId,
        passId,
        guardId,
        clientId: request.body.clientId,
      });
      const entry = await feedEntryById(db, storage, admitted.entryId);
      if (admitted.created && admitted.flatId && entry.type === 'visitor') {
        notifier.send('resident', flatUserIds(db, admitted.flatId), {
          type: 'visitor_arrived',
          data: { entryId: entry.id, flatId: admitted.flatId },
          text: pushText('visitorArrived', { name: entry.name }),
        });
      }
      return entry;
    },
  );

  // A plate read at the gate: a resident's registered vehicle, a visitor who came in with it today,
  // or unknown. Owners are shown by name and flat, never their number.
  app.post(
    '/societies/:societyId/vehicles/check',
    {
      onRequest: requireGuard,
      schema: {
        params: societyParams,
        body: vehicleCheckBody,
        response: { 200: vehicleCheckResponse },
      },
    },
    async request => {
      const { societyId } = request.params;
      await guardAt(db, guardOf(request).id, societyId);
      const number = compactPlate(request.body.number);
      const vehicle = await db
        .selectFrom('vehicles as v')
        .innerJoin('flats as f', 'f.id', 'v.flatId')
        .innerJoin('memberships as m', 'm.id', 'v.ownerMemberId')
        .leftJoin('users as u', 'u.id', 'm.userId')
        .select(eb => [
          'v.type',
          'f.label as flat',
          eb.fn.coalesce('u.name', 'm.name').as('owner'),
        ])
        .where('v.societyId', '=', societyId)
        .where('v.archivedAt', 'is', null)
        .where('v.number', '=', number)
        .executeTakeFirst();
      if (vehicle) {
        return { result: 'resident' as const, number, ...vehicle };
      }
      const visit = await selectEntries(db)
        .where('e.societyId', '=', societyId)
        .where('e.vehicle', '=', number)
        .where('e.arrivedAt', '>=', new Date(istTimestamp(today(), 0)))
        .orderBy('e.arrivedAt', 'desc')
        .executeTakeFirst();
      if (visit) {
        return {
          result: 'visitor' as const,
          number,
          entry: await toEntry(storage, visit),
        };
      }
      return { result: 'unknown' as const, number };
    },
  );

  // Flat picker on the new-entry form: labels only, never residents' names or numbers.
  app.get(
    '/societies/:societyId/flats',
    {
      onRequest: requireGuard,
      schema: {
        params: societyParams,
        querystring: flatSearchQuery,
        response: { 200: flatSearchResponse },
      },
    },
    async request => {
      const { societyId } = request.params;
      const like = containsPattern(request.query.search);
      const [, rows] = await Promise.all([
        guardAt(db, guardOf(request).id, societyId),
        db
          .selectFrom('flats as f')
          .leftJoin('blocks as b', 'b.id', 'f.blockId')
          .select(['f.id', 'f.label', 'b.name as block'])
          .where('f.societyId', '=', societyId)
          .where('f.label', 'ilike', like)
          .orderBy('f.label')
          .limit(20)
          .execute(),
      ]);
      return {
        flats: rows.map(row => ({ ...row, block: row.block ?? undefined })),
      };
    },
  );

  // Calls the flat through a masked number, so the guard never sees residents' numbers. No
  // telephony provider is chosen yet: logged, 204.
  app.post(
    '/societies/:societyId/entries/:id/call-flat',
    { onRequest: requireGuard, schema: { params: societyItemParams } },
    async (request, reply) => {
      const entry = await entryForGuard(
        guardOf(request).id,
        request.params.societyId,
        request.params.id,
      );
      request.log.info({ entryId: entry.id }, 'Call flat (no provider yet)');
      return reply.status(204).send();
    },
  );

  app.post(
    '/societies/:societyId/entries/:id/exit',
    {
      onRequest: requireGuard,
      schema: {
        params: societyItemParams,
        body: clientBody,
        response: { 200: guardVisitorEntrySchema },
      },
    },
    async request => {
      const entry = await entryForGuard(
        guardOf(request).id,
        request.params.societyId,
        request.params.id,
      );
      await db
        .updateTable('gateEntries')
        .set({ leftAt: sql<Date>`now()` })
        .where('id', '=', entry.id)
        .where('leftAt', 'is', null)
        .execute();
      return entryById(db, storage, entry.id);
    },
  );

  app.get(
    '/societies/:societyId/sos',
    {
      onRequest: requireGuard,
      schema: {
        params: societyParams,
        querystring: activeSosQuery,
        response: { 200: activeSosResponse },
      },
    },
    async request => {
      const { societyId } = request.params;
      const [, rows] = await Promise.all([
        guardAt(db, guardOf(request).id, societyId),
        selectSos(db)
          .where('s.societyId', '=', societyId)
          .where('s.cancelledAt', 'is', null)
          .where('s.resolvedAt', 'is', null)
          .orderBy('s.raisedAt', 'desc')
          .limit(20)
          .execute(),
      ]);
      return {
        sos: rows.map(row => ({
          id: row.id,
          flat: row.flat,
          kind: row.kind,
          raisedAt: row.raisedAt.toISOString(),
          raisedBy: { name: row.raisedByName ?? '' },
          acknowledgedBy: row.guardName ? { name: row.guardName } : null,
        })),
      };
    },
  );

  // "On my way": the first guard to respond is shown to the resident.
  app.post(
    '/societies/:societyId/sos/:id/acknowledge',
    {
      onRequest: requireGuard,
      schema: { params: societyItemParams, response: { 200: sosSchema } },
    },
    async request => {
      const { id: userId } = guardOf(request);
      const { societyId, id } = request.params;
      const [, row] = await Promise.all([
        guardAt(db, userId, societyId),
        selectSos(db)
          .where('s.id', '=', id)
          .where('s.societyId', '=', societyId)
          .executeTakeFirst(),
      ]);
      if (!row) {
        throw new AppError('NOT_FOUND');
      }
      if (row.cancelledAt || row.resolvedAt) {
        throw new AppError('SOS_CLOSED');
      }
      const updated = await db
        .updateTable('sosEvents')
        .set({ acknowledgedByUserId: userId, acknowledgedAt: sql<Date>`now()` })
        .where('id', '=', row.id)
        .where('acknowledgedAt', 'is', null)
        .returning('id')
        .executeTakeFirst();
      const sos = await sosById(db, row.id);
      if (updated) {
        notifier.send('resident', flatUserIds(db, row.flatId), {
          type: 'sos_acknowledged',
          data: { sosId: row.id, flatId: row.flatId },
          urgent: true,
          text: pushText('sosAcknowledged', {
            name: sos.acknowledgedBy?.name ?? '',
            flat: row.flat,
          }),
        });
      }
      return sos;
    },
  );

  return Promise.resolve();
};
