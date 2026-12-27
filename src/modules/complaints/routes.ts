import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { decodeCursor, page } from '../../lib/cursor.js';
import { flatItemParams, flatParams, pageQuery } from '../../lib/schemas.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import { callerIn } from '../households/members.js';
import {
  complaintOfFlat,
  raiseComplaint,
  residentStep,
  selectComplaints,
  toDetail,
  toSummary,
} from './complaints.js';
import {
  complaintDetail,
  complaintsPage,
  messageBody,
  newComplaintBody,
  photoUploadBody,
  photoUploadResponse,
  stepBody,
} from './schemas.js';

// Complaints in the resident app: raise one, follow it, write to the office, and say whether it
// is fixed. Any member of the flat can see and use its complaints.
export const complaintRoutes: FastifyPluginAsyncZod = app => {
  const { db, storage } = app;

  // A signed link to upload the complaint's photo straight to storage, before raising it.
  app.post(
    '/flats/:flatId/complaint-photos',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        body: photoUploadBody,
        response: { 200: photoUploadResponse },
      },
    },
    async request => {
      const caller = await callerIn(
        db,
        residentOf(request).id,
        request.params.flatId,
      );
      if (!storage) {
        throw new Error('File storage (R2) is not configured');
      }
      const { uploadUrl, key } = await storage.uploadLink(
        `complaints/${caller.societyId}`,
        'image/jpeg',
        request.body.size,
      );
      return { uploadUrl, photoKey: key };
    },
  );

  app.post(
    '/flats/:flatId/complaints',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        body: newComplaintBody,
        response: { 200: complaintDetail, 201: complaintDetail },
      },
    },
    async (request, reply) => {
      const { flatId } = request.params;
      const caller = await callerIn(db, residentOf(request).id, flatId);
      const { id, created } = await raiseComplaint(
        db,
        { userId: caller.userId, societyId: caller.societyId, flatId },
        request.body,
      );
      const detail = await toDetail(
        db,
        storage,
        await complaintOfFlat(db, flatId, id),
      );
      return reply.status(created ? 201 : 200).send(detail);
    },
  );

  // The flat's complaints, the latest activity first.
  app.get(
    '/flats/:flatId/complaints',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        querystring: pageQuery,
        response: { 200: complaintsPage },
      },
    },
    async request => {
      const { flatId } = request.params;
      const { cursor, limit } = request.query;
      const after = decodeCursor(cursor);
      const [, rows] = await Promise.all([
        callerIn(db, residentOf(request).id, flatId),
        selectComplaints(db)
          .where('c.flatId', '=', flatId)
          .$if(after !== null, qb =>
            qb.where(
              sql<boolean>`(c.updated_at, c.id) < (${new Date(after?.at ?? 0)}, ${after?.id ?? ''}::uuid)`,
            ),
          )
          .orderBy('c.updatedAt', 'desc')
          .orderBy('c.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row =>
        row.updatedAt.toISOString(),
      );
      return { complaints: items.map(toSummary), nextCursor };
    },
  );

  app.get(
    '/flats/:flatId/complaints/:id',
    {
      onRequest: requireResident,
      schema: { params: flatItemParams, response: { 200: complaintDetail } },
    },
    async request => {
      const { flatId, id } = request.params;
      const [, row] = await Promise.all([
        callerIn(db, residentOf(request).id, flatId),
        complaintOfFlat(db, flatId, id),
      ]);
      return toDetail(db, storage, row);
    },
  );

  // A message, "yes, it's fixed" and "no, reopen" share one shape: do the step, return the complaint.
  const step = (
    path: 'messages' | 'confirm' | 'reopen',
    kind: 'message' | 'confirm' | 'reopen',
  ) =>
    app.post(
      `/flats/:flatId/complaints/:id/${path}`,
      {
        onRequest: requireResident,
        schema: {
          params: flatItemParams,
          body: kind === 'message' ? messageBody : stepBody,
          response: { 200: complaintDetail },
        },
      },
      async request => {
        const { flatId, id } = request.params;
        const caller = await callerIn(db, residentOf(request).id, flatId);
        await residentStep(
          db,
          { userId: caller.userId, flatId },
          id,
          kind,
          request.body.text,
        );
        return toDetail(db, storage, await complaintOfFlat(db, flatId, id));
      },
    );
  step('messages', 'message');
  step('confirm', 'confirm');
  step('reopen', 'reopen');

  return Promise.resolve();
};
