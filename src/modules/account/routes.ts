import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { App } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { isAdmin } from '../auth/apps.js';
import { pushText } from '../../lib/push-text.js';
import { idParams } from '../../lib/schemas.js';
import {
  guardOf,
  requireGuard,
  requireResident,
  residentOf,
} from '../../plugins/auth.js';
import { callerIn, lockFlat } from '../households/members.js';
import {
  contactSchema,
  contactsResponse,
  deviceBody,
  deviceResponse,
  feedbackBody,
  newContactBody,
} from './schemas.js';

// Account pieces both apps have, mounted at the root (resident) and under /guard: the device that
// gets push notifications, feedback, a test notification, and deleting the account.
const MAX_FEEDBACK_PER_DAY = 10;

export const accountRoutes: FastifyPluginAsyncZod<{ app: App }> = (
  server,
  { app },
) => {
  const { db, notifier } = server;
  const requireApp = app === 'resident' ? requireResident : requireGuard;
  const userOf = app === 'resident' ? residentOf : guardOf;

  // On sign-in and whenever the push token or language changes. A token moves to whoever signed
  // in on that phone last.
  server.post(
    '/devices',
    {
      onRequest: requireApp,
      schema: {
        body: deviceBody,
        response: { 200: deviceResponse },
      },
    },
    async request => {
      const values = { userId: userOf(request).id, app, ...request.body };
      const device = await db
        .insertInto('devices')
        .values(values)
        .onConflict(oc => oc.column('pushToken').doUpdateSet(values))
        .returning('id')
        .executeTakeFirstOrThrow();
      return { deviceId: device.id };
    },
  );

  // On sign-out: this phone stops getting the account's notifications.
  server.delete(
    '/devices/:id',
    { onRequest: requireApp, schema: { params: idParams } },
    async (request, reply) => {
      await db
        .deleteFrom('devices')
        .where('id', '=', request.params.id)
        .where('userId', '=', userOf(request).id)
        .execute();
      return reply.status(204).send();
    },
  );

  server.post(
    '/feedback',
    {
      onRequest: requireApp,
      schema: {
        body: feedbackBody,
      },
    },
    async (request, reply) => {
      const userId = userOf(request).id;
      const { flatId, ...body } = request.body;
      const flat = flatId ? await callerIn(db, userId, flatId) : undefined;
      // Checked and saved under a lock per user: a double tap saves once, and a day's feedback is
      // capped.
      await db.transaction().execute(async trx => {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`feedback:${userId}`}))`.execute(
          trx,
        );
        const recent = await trx
          .selectFrom('feedback')
          .select(['message', 'createdAt'])
          .where('userId', '=', userId)
          .where('createdAt', '>', sql<Date>`now() - interval '1 day'`)
          .orderBy('createdAt', 'desc')
          .limit(MAX_FEEDBACK_PER_DAY)
          .execute();
        const sentJustNow = recent.some(
          row =>
            row.message === body.message &&
            Date.now() - row.createdAt.getTime() < 60_000,
        );
        if (sentJustNow) {
          return;
        }
        if (recent.length >= MAX_FEEDBACK_PER_DAY) {
          throw new AppError('TOO_MANY_FEEDBACK');
        }
        await trx
          .insertInto('feedback')
          .values({
            userId,
            app,
            kind: body.kind,
            message: body.message,
            appVersion: body.appVersion ?? null,
            platform: body.platform ?? null,
            osVersion: body.osVersion ?? null,
            device: body.device ?? null,
            societyId: flat?.societyId ?? null,
            flatId: flatId ?? null,
          })
          .execute();
      });
      return reply.status(204).send();
    },
  );

  // A real push to the account's devices, so the check covers delivery end to end.
  server.post(
    '/me/test-notification',
    { onRequest: requireApp },
    async (request, reply) => {
      notifier.send(app, [userOf(request).id], {
        type: 'test',
        data: {},
        text: pushText('test'),
      });
      return reply.status(204).send();
    },
  );

  // Account deletion (both stores require it). Nothing is deleted: the account is anonymised and
  // archived (the number can sign up again), their flats' memberships, vehicles, unused passes
  // and emergency contacts are archived, guard duties ended, devices dropped. Entries and
  // payments keep pointing at the archived account. Blocked while an owner still has other people
  // in the flat, or an owner / tenant's flat has unpaid dues. Tokens stop working at once.
  server.delete('/me', { onRequest: requireApp }, async (request, reply) => {
    const userId = userOf(request).id;
    await db.transaction().execute(async trx => {
      // A society must not be left without its admin.
      if (await isAdmin(trx, userId)) {
        throw new AppError('ADMIN_CANNOT_DELETE');
      }
      const mine = await trx
        .selectFrom('memberships')
        .select(['id', 'flatId', 'role'])
        .where('userId', '=', userId)
        .where('archivedAt', 'is', null)
        .orderBy('flatId')
        .execute();
      for (const flat of new Set(mine.map(row => row.flatId))) {
        await lockFlat(trx, flat);
      }
      for (const { id, flatId, role } of mine) {
        if (role === 'owner') {
          const others = await trx
            .selectFrom('memberships')
            .select('id')
            .where('flatId', '=', flatId)
            .where('id', '!=', id)
            .where('archivedAt', 'is', null)
            .executeTakeFirst();
          if (others) {
            throw new AppError('OWNER_HAS_PEOPLE');
          }
        }
        if (role !== 'resident') {
          const unpaid = await trx
            .selectFrom('bills')
            .select('id')
            .where('flatId', '=', flatId)
            .where('paidAt', 'is', null)
            .executeTakeFirst();
          if (unpaid) {
            throw new AppError('UNPAID_DUES');
          }
        }
      }
      // A tenant's household leaves with them (as when the tenant is removed).
      const tenantFlats = mine
        .filter(row => row.role === 'tenant')
        .map(row => row.flatId);
      const archived = await trx
        .updateTable('memberships')
        .set({
          status: 'removed',
          archivedAt: sql<Date>`now()`,
          inviteExpiresAt: null,
          // Their own rows only; the family just gets removed.
          name: sql<string>`CASE WHEN user_id = ${userId} THEN 'Deleted user' ELSE name END`,
          phone: sql<string>`CASE WHEN user_id = ${userId} THEN '+99' || lpad((abs(hashtextextended(${userId}, 0)) % 1000000000000)::text, 12, '0') ELSE phone END`,
        })
        .where('archivedAt', 'is', null)
        .where(eb =>
          eb.or([
            eb('userId', '=', userId),
            ...(tenantFlats.length
              ? [
                  eb.and([
                    eb('flatId', 'in', tenantFlats),
                    eb('household', '=', 'tenant'),
                  ]),
                ]
              : []),
          ]),
        )
        .returning('id')
        .execute();
      const ids = archived.map(row => row.id);
      if (ids.length) {
        await trx
          .updateTable('vehicles')
          .set({ archivedAt: sql<Date>`now()` })
          .where('ownerMemberId', 'in', ids)
          .where('archivedAt', 'is', null)
          .execute();
        await trx
          .updateTable('gatePasses')
          .set({ cancelledAt: sql<Date>`now()` })
          .where('createdByMemberId', 'in', ids)
          .where('usedAt', 'is', null)
          .where('cancelledAt', 'is', null)
          .execute();
      }
      await trx
        .updateTable('emergencyContacts')
        .set({ archivedAt: sql<Date>`now()` })
        .where('userId', '=', userId)
        .where('archivedAt', 'is', null)
        .execute();
      await trx
        .updateTable('guardAssignments')
        .set({ endedAt: sql<Date>`now()` })
        .where('userId', '=', userId)
        .where('endedAt', 'is', null)
        .execute();
      await trx.deleteFrom('devices').where('userId', '=', userId).execute();
      // The number is replaced by one that can't be real (+99…), so it is free to sign up again.
      const deleted = await trx
        .updateTable('users')
        .set({
          name: 'Deleted user',
          phone: sql<string>`'+99' || lpad((abs(hashtextextended(id::text, 0)) % 1000000000000)::text, 12, '0')`,
          deletedAt: sql<Date>`now()`,
        })
        .where('id', '=', userId)
        .where('deletedAt', 'is', null)
        .returning('id')
        .executeTakeFirst();
      if (!deleted) {
        throw new AppError('NOT_FOUND');
      }
    });
    request.log.info({ userId }, 'Account deleted');
    return reply.status(204).send();
  });

  return Promise.resolve();
};

// Emergency contacts (resident app): up to 3 people outside the user's flats, alerted on SOS.
const MAX_CONTACTS = 3;

export const emergencyContactRoutes: FastifyPluginAsyncZod = app => {
  const { db } = app;

  app.get(
    '/me/emergency-contacts',
    {
      onRequest: requireResident,
      schema: {
        response: { 200: contactsResponse },
      },
    },
    async request => ({
      contacts: await db
        .selectFrom('emergencyContacts')
        .select(['id', 'name', 'phone'])
        .where('userId', '=', residentOf(request).id)
        .where('archivedAt', 'is', null)
        .orderBy('createdAt')
        .execute(),
    }),
  );

  app.post(
    '/me/emergency-contacts',
    {
      onRequest: requireResident,
      schema: {
        body: newContactBody,
        response: { 200: contactSchema, 201: contactSchema },
      },
    },
    async (request, reply) => {
      const { id: userId } = residentOf(request);
      const { name, phone } = request.body;
      // Checks and insert in one transaction, locked per user: two adds at once can't both pass the
      // limit or the duplicate check.
      const contact = await db.transaction().execute(async trx => {
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`contacts:${userId}`}))`.execute(
          trx,
        );
        // People in the user's flats (or the user) are alerted anyway.
        const inFlat = await trx
          .selectFrom('memberships as m')
          .select('m.id')
          .where('m.phone', '=', phone)
          .where('m.archivedAt', 'is', null)
          .where('m.flatId', 'in', eb =>
            eb
              .selectFrom('memberships')
              .select('flatId')
              .where('userId', '=', userId)
              .where('status', '=', 'active'),
          )
          .executeTakeFirst();
        if (inFlat) {
          throw new AppError('IN_YOUR_FLAT');
        }
        const contacts = await trx
          .selectFrom('emergencyContacts')
          .select(['id', 'name', 'phone'])
          .where('userId', '=', userId)
          .where('archivedAt', 'is', null)
          .execute();
        // A double tap: the same number and name is already there, so return it.
        const same = contacts.find(contact => contact.phone === phone);
        if (same) {
          if (same.name !== name) {
            throw new AppError('ALREADY_ADDED');
          }
          return { ...same, created: false };
        }
        if (contacts.length >= MAX_CONTACTS) {
          throw new AppError('LIMIT_REACHED');
        }
        return trx
          .insertInto('emergencyContacts')
          .values({ userId, name, phone })
          .returning(['id', 'name', 'phone'])
          .executeTakeFirstOrThrow()
          .then(row => ({ ...row, created: true }));
      });
      // They're told by WhatsApp / SMS once a provider is chosen.
      const { created, ...body } = contact;
      if (!created) {
        return reply.status(200).send(body);
      }
      request.log.info({ contactId: contact.id }, 'Emergency contact added');
      return reply.status(201).send(body);
    },
  );

  app.delete(
    '/me/emergency-contacts/:id',
    {
      onRequest: requireResident,
      schema: { params: idParams },
    },
    async (request, reply) => {
      // Archived, not deleted.
      await db
        .updateTable('emergencyContacts')
        .set({ archivedAt: sql<Date>`now()` })
        .where('id', '=', request.params.id)
        .where('userId', '=', residentOf(request).id)
        .where('archivedAt', 'is', null)
        .execute();
      return reply.status(204).send();
    },
  );

  return Promise.resolve();
};
