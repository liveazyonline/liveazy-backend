import { sql, type Transaction } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { DB, Household } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { pickLanguage } from '../../lib/language.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import { pushText } from '../../lib/push-text.js';
import { residentProfile } from '../auth/profiles.js';
import type { InviteSender } from './invite-sender.js';
import { acceptInvite, declineInvite } from './invites.js';
import {
  callerIn,
  canRemove,
  householdForNew,
  inviteExpiry,
  listMembers,
  lockFlat,
  resendWaitSeconds,
  type Caller,
} from './members.js';
import { flatParams, idParams } from '../../lib/schemas.js';
import { residentUser } from '../auth/schemas.js';
import {
  addMemberBody,
  member,
  memberParams,
  membersResponse,
} from './schemas.js';

// At most this many people in one household, and this many invites to a flat per day.
const MAX_PEOPLE_PER_HOUSEHOLD = 10;
const MAX_INVITES_PER_DAY = 10;

// Manage people (liveazy-app/src/features/household): the people of a flat, adding family or a
// tenant (WhatsApp invite), sending an invite again, removing someone; and the invited person
// accepting or declining ("Not me"). Rules in members.ts and invites.ts.
export const householdRoutes: FastifyPluginAsyncZod<{
  inviteSender: InviteSender;
}> = (app, { inviteSender }) => {
  const { db, notifier } = app;

  // A failed send keeps the invite: the person can still join, and "Send invite again" retries.
  const sendInvite = async (
    caller: Caller,
    phone: string,
    language: ReturnType<typeof pickLanguage>,
  ) => {
    try {
      await inviteSender.send({
        phone,
        inviterName: caller.name,
        flat: caller.flat,
        society: caller.society,
        language,
      });
    } catch (error) {
      app.log.error({ err: error }, 'Invite not sent');
    }
  };

  // Each add sends a WhatsApp message: cap the household and the invites per day (archived people
  // count towards the day, so removing and adding again in a loop is stopped too).
  const checkLimits = async (
    trx: Transaction<DB>,
    flatId: string,
    household: Household,
  ) => {
    const [people, recent] = await Promise.all([
      trx
        .selectFrom('memberships')
        .select(eb => eb.fn.countAll<string>().as('count'))
        .where('flatId', '=', flatId)
        .where('household', '=', household)
        .where('archivedAt', 'is', null)
        .executeTakeFirstOrThrow(),
      trx
        .selectFrom('memberships')
        .select(eb => eb.fn.countAll<string>().as('count'))
        .where('flatId', '=', flatId)
        .where('status', '!=', 'active')
        .where('createdAt', '>', sql<Date>`now() - interval '1 day'`)
        .executeTakeFirstOrThrow(),
    ]);
    if (Number(people.count) >= MAX_PEOPLE_PER_HOUSEHOLD) {
      throw new AppError('TOO_MANY_PEOPLE');
    }
    if (Number(recent.count) >= MAX_INVITES_PER_DAY) {
      throw new AppError('TOO_MANY_INVITES');
    }
  };

  app.get(
    '/flats/:flatId/members',
    {
      onRequest: requireResident,
      schema: { params: flatParams, response: { 200: membersResponse } },
    },
    async request => {
      const { id: userId } = residentOf(request);
      const { flatId } = request.params;
      await callerIn(db, userId, flatId);
      return { members: await listMembers(db, flatId, userId) };
    },
  );

  app.post(
    '/flats/:flatId/members',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        body: addMemberBody,
        response: { 201: member },
      },
    },
    async (request, reply) => {
      const { id: userId } = residentOf(request);
      const { flatId } = request.params;
      const { name, phone, role } = request.body;

      const { caller, memberId, accountId } = await db
        .transaction()
        .execute(async trx => {
          await lockFlat(trx, flatId);
          const caller = await callerIn(trx, userId, flatId);
          const household = householdForNew(caller, role);
          if (phone === caller.phone) {
            throw new AppError('THATS_YOU');
          }
          const existing = await trx
            .selectFrom('memberships')
            .select(['id', 'phone', 'role', 'status', 'invitedByMemberId'])
            .where('flatId', '=', flatId)
            .where('archivedAt', 'is', null)
            .where(eb =>
              eb.or([eb('phone', '=', phone), eb('role', '=', 'tenant')]),
            )
            .execute();
          const same = existing.find(m => m.phone === phone);
          // The same person added again by the same caller (a double tap): that invite, as is.
          if (
            same?.status === 'invited' &&
            same.role === role &&
            same.invitedByMemberId === caller.memberId
          ) {
            return { caller, memberId: same.id, accountId: undefined };
          }
          if (same) {
            throw new AppError('ALREADY_IN_FLAT');
          }
          await checkLimits(trx, flatId, household);
          if (role === 'tenant' && existing.length > 0) {
            throw new AppError('HAS_TENANT');
          }

          // Everyone starts invited, account or not: they join only once the person signed in
          // with this number accepts (invites.ts), so a mistyped number sees nothing.
          const account = await trx
            .selectFrom('users')
            .select('id')
            .where('phone', '=', phone)
            .executeTakeFirst();
          const created = await trx
            .insertInto('memberships')
            .values({
              societyId: caller.societyId,
              flatId,
              name,
              phone,
              role,
              household,
              invitedByMemberId: caller.memberId,
              status: 'invited',
              inviteExpiresAt: inviteExpiry(),
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          return { caller, memberId: created.id, accountId: account?.id };
        });

      await sendInvite(
        caller,
        phone,
        pickLanguage(request.headers['accept-language']),
      );
      // Someone already using the app also gets a push to open it and answer.
      if (accountId) {
        notifier.send('resident', [accountId], {
          type: 'flat_invite',
          data: { inviteId: memberId },
          text: pushText('flatInvite', { by: caller.name, flat: caller.flat }),
        });
      }
      const [created] = await listMembers(db, flatId, userId, memberId);
      if (!created) {
        throw new AppError('INTERNAL');
      }
      return reply.status(201).send(created);
    },
  );

  app.post(
    '/flats/:flatId/members/:memberId/resend-invite',
    { onRequest: requireResident, schema: { params: memberParams } },
    async (request, reply) => {
      const { id: userId } = residentOf(request);
      const { flatId, memberId } = request.params;
      const caller = await callerIn(db, userId, flatId);
      const target = await db
        .selectFrom('memberships')
        .select(['id', 'role', 'household', 'phone', 'inviteExpiresAt'])
        .where('id', '=', memberId)
        .where('flatId', '=', flatId)
        .where('status', '=', 'invited')
        .executeTakeFirst();
      if (!target?.inviteExpiresAt) {
        throw new AppError('NOT_FOUND');
      }
      if (!canRemove(caller, target)) {
        throw new AppError('NOT_ALLOWED');
      }
      const wait = resendWaitSeconds(target.inviteExpiresAt);
      if (wait > 0) {
        throw new AppError('RATE_LIMITED', { retryAfterSeconds: wait });
      }
      // Only if no one resent it meanwhile: two taps at once send one invite.
      const renewed = await db
        .updateTable('memberships')
        .set({ inviteExpiresAt: inviteExpiry() })
        .where('id', '=', target.id)
        .where('inviteExpiresAt', '=', target.inviteExpiresAt)
        .returning('id')
        .executeTakeFirst();
      if (!renewed) {
        throw new AppError('RATE_LIMITED');
      }
      await sendInvite(
        caller,
        target.phone,
        pickLanguage(request.headers['accept-language']),
      );
      return reply.status(204).send();
    },
  );

  app.delete(
    '/flats/:flatId/members/:memberId',
    { onRequest: requireResident, schema: { params: memberParams } },
    async (request, reply) => {
      const { id: userId } = residentOf(request);
      const { flatId, memberId } = request.params;
      await db.transaction().execute(async trx => {
        await lockFlat(trx, flatId);
        const caller = await callerIn(trx, userId, flatId);
        const target = await trx
          .selectFrom('memberships')
          .select(['id', 'role', 'household'])
          .where('id', '=', memberId)
          .where('flatId', '=', flatId)
          .where('archivedAt', 'is', null)
          .executeTakeFirst();
        if (!target) {
          throw new AppError('NOT_FOUND');
        }
        if (!canRemove(caller, target)) {
          throw new AppError('NOT_ALLOWED');
        }
        // Removing the tenant ends the tenancy: their whole household goes. Nothing is deleted:
        // the people, their vehicles and their unused gate passes are archived.
        const archived = await trx
          .updateTable('memberships')
          .set({
            status: 'removed',
            archivedAt: sql<Date>`now()`,
            archivedByMemberId: caller.memberId,
            inviteExpiresAt: null,
          })
          .where('flatId', '=', flatId)
          .where('archivedAt', 'is', null)
          .$call(query =>
            target.role === 'tenant'
              ? query.where('household', '=', 'tenant')
              : query.where('id', '=', target.id),
          )
          .returning('id')
          .execute();
        const ids = archived.map(row => row.id);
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
      });
      return reply.status(204).send();
    },
  );

  // The invited person joins; returns their profile with the new flat.
  app.post(
    '/invites/:id/accept',
    {
      onRequest: requireResident,
      schema: { params: idParams, response: { 200: residentUser } },
    },
    async request => {
      const { id: userId } = residentOf(request);
      const { flatId, flat, inviterUserId } = await acceptInvite(
        db,
        userId,
        request.params.id,
      );
      const user = await residentProfile(db, userId);
      if (!user) {
        throw new AppError('UNAUTHORIZED');
      }
      if (inviterUserId) {
        notifier.send('resident', [inviterUserId], {
          type: 'member_joined',
          data: { flatId },
          text: pushText('memberJoined', { name: user.name, flat }),
        });
      }
      return user;
    },
  );

  // "Not me": a wrong number. The invite is closed and whoever sent it is told to check it.
  app.post(
    '/invites/:id/decline',
    { onRequest: requireResident, schema: { params: idParams } },
    async (request, reply) => {
      const { flatId, flat, inviterUserId, addedAs } = await declineInvite(
        db,
        residentOf(request).id,
        request.params.id,
      );
      if (inviterUserId) {
        notifier.send('resident', [inviterUserId], {
          type: 'invite_declined',
          data: { flatId },
          text: pushText('inviteDeclined', { name: addedAs, flat }),
        });
      }
      return reply.status(204).send();
    },
  );

  return Promise.resolve();
};
