import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { flatUserIds, guardUserIds } from '../../lib/access.js';
import { cursorAt, decodeCursor, page } from '../../lib/cursor.js';
import { pushText } from '../../lib/push-text.js';
import { minuteNow, today } from '../../lib/time.js';
import { flatItemParams, flatParams, pageQuery } from '../../lib/schemas.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import {
  decideEntry,
  entryById,
  selectEntries,
  toEntries,
} from '../gate/entries.js';
import { cancelPass, createPass, toPass } from '../gate/passes.js';
import { passSchema } from '../gate/schemas.js';
import { callerIn } from '../households/members.js';
import {
  decisionBody,
  newPassBody,
  passesPage,
  passesQuery,
  residentEntriesPage,
  residentEntrySchema,
  visitorRequestsResponse,
} from './schemas.js';

// The entry as the resident app shows it: `decidedByMe` says whether the signed-in member
// answered it.
function forMember<T extends { decidedByMemberId?: string | undefined }>(
  entry: T,
  memberId: string,
) {
  const { decidedByMemberId, ...rest } = entry;
  return { ...rest, decidedByMe: decidedByMemberId === memberId };
}

// Resident app, Visitors tab: who came to the flat, visitors waiting at the gate (approve / deny),
// and gate passes (visitors invited ahead). The rules are in gate/entries.ts and gate/passes.ts.
export const visitorRoutes: FastifyPluginAsyncZod = app => {
  const { db, storage, notifier } = app;

  app.get(
    '/flats/:flatId/visitors',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        querystring: pageQuery,
        response: { 200: residentEntriesPage },
      },
    },
    async request => {
      const { flatId } = request.params;
      const { limit, cursor } = request.query;
      const after = decodeCursor(cursor);
      let query = selectEntries(db).where('e.flatId', '=', flatId);
      if (after) {
        query = query.where(eb =>
          eb(
            eb.refTuple('e.arrivedAt', 'e.id'),
            '<',
            eb.tuple(new Date(after.at), after.id),
          ),
        );
      }
      const [caller, rows] = await Promise.all([
        callerIn(db, residentOf(request).id, flatId),
        query
          .orderBy('e.arrivedAt', 'desc')
          .orderBy('e.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row =>
        row.arrivedAt.toISOString(),
      );
      const entries = await toEntries(storage, items);
      return {
        entries: entries.map(entry => forMember(entry, caller.memberId)),
        nextCursor,
      };
    },
  );

  app.get(
    '/flats/:flatId/visitor-requests',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        response: { 200: visitorRequestsResponse },
      },
    },
    async request => {
      const { flatId } = request.params;
      const [, rows] = await Promise.all([
        callerIn(db, residentOf(request).id, flatId),
        selectEntries(db)
          .where('e.flatId', '=', flatId)
          .where('e.status', '=', 'waiting')
          .orderBy('e.arrivedAt', 'desc')
          .limit(20)
          .execute(),
      ]);
      return { requests: await toEntries(storage, rows) };
    },
  );

  // Approve / deny; the first answer from anyone in the flat wins.
  app.post(
    '/flats/:flatId/entries/:id/decision',
    {
      onRequest: requireResident,
      schema: {
        params: flatItemParams,
        body: decisionBody,
        response: { 200: residentEntrySchema },
      },
    },
    async request => {
      const { id: userId } = residentOf(request);
      const { flatId } = request.params;
      const { changed, approved, caller } = await decideEntry(db, {
        userId,
        flatId,
        entryId: request.params.id,
        decision: request.body.decision,
      });
      const result = await entryById(db, storage, request.params.id);
      if (changed) {
        const values = {
          name: result.name,
          flat: result.flat,
          by: caller.name,
        };
        notifier.send('guard', guardUserIds(db, caller.societyId), {
          type: 'entry_replied',
          data: { entryId: result.id },
          text: pushText(approved ? 'entryApproved' : 'entryDenied', values),
        });
        notifier.send(
          'resident',
          flatUserIds(db, flatId).then(ids => ids.filter(id => id !== userId)),
          {
            type: 'visitor_decided',
            data: { entryId: result.id, flatId },
            text: pushText(
              approved ? 'visitorApproved' : 'visitorDenied',
              values,
            ),
          },
        );
      }
      return forMember(result, caller.memberId);
    },
  );

  // `current`: passes not used and not over yet, soonest first (so a pass valid today is never
  // pushed to a later page by newer ones). `past`: used or over, latest first.
  app.get(
    '/flats/:flatId/passes',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        querystring: passesQuery,
        response: { 200: passesPage },
      },
    },
    async request => {
      const { flatId } = request.params;
      const { limit, cursor, status } = request.query;
      const after = decodeCursor(cursor, cursorAt.day);
      const day = today();
      const minute = minuteNow();
      const current = status === 'current';
      let query = db
        .selectFrom('gatePasses')
        .selectAll()
        .where('flatId', '=', flatId)
        .where('cancelledAt', 'is', null)
        .where(eb => {
          const notOver = eb.and([
            eb('usedAt', 'is', null),
            eb.or([
              eb('endDay', '>', day),
              eb.and([eb('endDay', '=', day), eb('toMinute', '>', minute)]),
            ]),
          ]);
          return current ? notOver : eb.not(notOver);
        });
      if (after) {
        query = query.where(eb =>
          eb(
            eb.refTuple(current ? 'startDay' : 'endDay', 'id'),
            current ? '>' : '<',
            eb.tuple(after.at, after.id),
          ),
        );
      }
      query = current
        ? query.orderBy('startDay').orderBy('id')
        : query.orderBy('endDay', 'desc').orderBy('id', 'desc');
      const [, rows] = await Promise.all([
        callerIn(db, residentOf(request).id, flatId),
        query.limit(limit + 1).execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row =>
        current ? row.startDay : row.endDay,
      );
      return { passes: items.map(toPass), nextCursor };
    },
  );

  app.post(
    '/flats/:flatId/passes',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        body: newPassBody,
        response: { 201: passSchema },
      },
    },
    async (request, reply) => {
      const pass = await createPass(
        db,
        residentOf(request).id,
        request.params.flatId,
        request.body,
      );
      return reply.status(201).send(pass);
    },
  );

  // Cancel a pass before it's used. Anyone in the flat may.
  app.delete(
    '/flats/:flatId/passes/:id',
    { onRequest: requireResident, schema: { params: flatItemParams } },
    async (request, reply) => {
      const { flatId, id } = request.params;
      await cancelPass(db, residentOf(request).id, flatId, id);
      return reply.status(204).send();
    },
  );

  return Promise.resolve();
};
