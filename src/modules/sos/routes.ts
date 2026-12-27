import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  flatUserIds,
  guardUserIds,
  memberOfSociety,
} from '../../lib/access.js';
import { AppError } from '../../lib/errors.js';
import { pushText } from '../../lib/push-text.js';
import {
  flatItemParams,
  flatParams,
  societyParams,
} from '../../lib/schemas.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import { callerIn } from '../households/members.js';
import { raiseSosBody, societyResponse, sosSchema } from './schemas.js';
import { selectSos, sosById, toSos } from './sos.js';

// Resident app SOS: raise one (guards on duty and the flat are alerted at once), watch for
// "Security is on the way", cancel a false alarm. Plus the society's details for the SOS screen.
export const sosRoutes: FastifyPluginAsyncZod = app => {
  const { db, notifier } = app;

  const alert = (
    sos: { id: string; flat: string; societyId: string; flatId: string },
    raisedBy: { userId: string; name: string },
    key: 'sosRaised' | 'sosCancelled',
  ) => {
    const push = {
      type:
        key === 'sosRaised'
          ? ('sos_raised' as const)
          : ('sos_cancelled' as const),
      data: { sosId: sos.id, flatId: sos.flatId },
      urgent: key === 'sosRaised',
      text: pushText(key, { flat: sos.flat, name: raisedBy.name }),
    };
    notifier.send('guard', guardUserIds(db, sos.societyId), push);
    notifier.send(
      'resident',
      flatUserIds(db, sos.flatId).then(ids =>
        ids.filter(id => id !== raisedBy.userId),
      ),
      push,
    );
  };

  // A retry with the same clientId returns the first SOS instead of raising a second alarm.
  app.post(
    '/flats/:flatId/sos',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        body: raiseSosBody,
        response: { 201: sosSchema },
      },
    },
    async (request, reply) => {
      const { id: userId } = residentOf(request);
      const caller = await callerIn(db, userId, request.params.flatId);
      const inserted = await db
        .insertInto('sosEvents')
        .values({
          societyId: caller.societyId,
          flatId: request.params.flatId,
          raisedByMemberId: caller.memberId,
          raisedByUserId: userId,
          kind: request.body.kind ?? null,
          clientId: request.body.clientId,
        })
        .onConflict(oc =>
          oc.columns(['raisedByUserId', 'clientId']).doNothing(),
        )
        .returning('id')
        .executeTakeFirst();
      const row = await selectSos(db)
        .where('s.raisedByUserId', '=', userId)
        .where('s.clientId', '=', request.body.clientId)
        .executeTakeFirstOrThrow();
      if (inserted) {
        request.log.warn({ sosId: row.id, flat: row.flat }, 'SOS raised');
        alert(row, { userId, name: caller.name }, 'sosRaised');
        // Emergency contacts may not have the app: they get a WhatsApp / SMS once a provider is
        // chosen. Logged for now.
        const contacts = await db
          .selectFrom('emergencyContacts')
          .select('phone')
          .where('userId', '=', userId)
          .where('archivedAt', 'is', null)
          .execute();
        request.log.info(
          { sosId: row.id, contacts: contacts.length },
          'Emergency contacts to alert (no provider yet)',
        );
      }
      return reply.status(201).send(await sosById(db, row.id));
    },
  );

  // The flat's running SOS, or null: the "SOS active" banner on every phone of the flat, after a
  // restart too.
  app.get(
    '/flats/:flatId/sos/active',
    {
      onRequest: requireResident,
      schema: { params: flatParams, response: { 200: sosSchema.nullable() } },
    },
    async request => {
      const { flatId } = request.params;
      const [, row] = await Promise.all([
        callerIn(db, residentOf(request).id, flatId),
        selectSos(db)
          .where('s.flatId', '=', flatId)
          .where('s.cancelledAt', 'is', null)
          .where('s.resolvedAt', 'is', null)
          .orderBy('s.raisedAt', 'desc')
          .executeTakeFirst(),
      ]);
      return row ? toSos(row) : null;
    },
  );

  // Read and access check together: the SOS must be this flat's.
  const sosOfFlat = async (userId: string, flatId: string, id: string) => {
    const [caller, row] = await Promise.all([
      callerIn(db, userId, flatId),
      selectSos(db)
        .where('s.id', '=', id)
        .where('s.flatId', '=', flatId)
        .executeTakeFirst(),
    ]);
    if (!row) {
      throw new AppError('NOT_FOUND');
    }
    return { caller, row };
  };

  app.get(
    '/flats/:flatId/sos/:id',
    {
      onRequest: requireResident,
      schema: { params: flatItemParams, response: { 200: sosSchema } },
    },
    async request => {
      const { flatId, id } = request.params;
      const { row } = await sosOfFlat(residentOf(request).id, flatId, id);
      return toSos(row);
    },
  );

  app.post(
    '/flats/:flatId/sos/:id/cancel',
    {
      onRequest: requireResident,
      schema: { params: flatItemParams, response: { 200: sosSchema } },
    },
    async request => {
      const { id: userId } = residentOf(request);
      const { flatId, id } = request.params;
      const { caller, row } = await sosOfFlat(userId, flatId, id);
      if (row.resolvedAt) {
        throw new AppError('SOS_CLOSED');
      }
      // Only the request that actually cancels it tells everyone.
      const cancelled = await db
        .updateTable('sosEvents')
        .set({ cancelledAt: sql<Date>`now()` })
        .where('id', '=', row.id)
        .where('cancelledAt', 'is', null)
        .where('resolvedAt', 'is', null)
        .returning('id')
        .executeTakeFirst();
      if (cancelled) {
        alert(row, { userId, name: caller.name }, 'sosCancelled');
      }
      return sosById(db, row.id);
    },
  );

  // The society, with the guards on duty to call from the SOS screen.
  app.get(
    '/societies/:societyId',
    {
      onRequest: requireResident,
      schema: {
        params: societyParams,
        response: { 200: societyResponse },
      },
    },
    async request => {
      const [, society, security] = await Promise.all([
        memberOfSociety(db, residentOf(request).id, request.params.societyId),
        db
          .selectFrom('societies')
          .select(['id', 'name', 'address'])
          .where('id', '=', request.params.societyId)
          .executeTakeFirst(),
        db
          .selectFrom('guardAssignments as a')
          .innerJoin('users as u', 'u.id', 'a.userId')
          .select(['u.name', 'u.phone'])
          .where('a.societyId', '=', request.params.societyId)
          .where('a.endedAt', 'is', null)
          .where('u.status', '=', 'active')
          .orderBy('u.name')
          .execute(),
      ]);
      if (!society) {
        throw new AppError('NOT_FOUND');
      }
      return { ...society, security };
    },
  );

  return Promise.resolve();
};
