import { sql, type ExpressionBuilder, type Transaction } from 'kysely';
import type { Database } from '../../db/database.js';
import type { DB } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';

// Invites to a flat. Whoever an owner or tenant adds (name + number) stays invited until the person
// signed in with that number (proven by its OTP) accepts; until then they see nothing of the flat.
// "Not me" (a wrong number) closes the invite. Either answer is pushed to whoever sent it, so a
// wrong number is noticed at once. Invites expire after INVITE_TTL_HOURS (members.ts).
type Db = Database | Transaction<DB>;

// The signed-in user's own phone number, for matching invites.
const phoneOf =
  (userId: string) => (eb: ExpressionBuilder<DB, 'memberships'>) =>
    eb.selectFrom('users').select('phone').where('id', '=', userId);

// Open invites for the user's number: flat, society, role and who invited them.
export function pendingInvites(db: Db, userId: string) {
  return db
    .selectFrom('memberships as m')
    .innerJoin('flats as f', 'f.id', 'm.flatId')
    .innerJoin('societies as s', 's.id', 'm.societyId')
    .leftJoin('memberships as i', 'i.id', 'm.invitedByMemberId')
    .leftJoin('users as iu', 'iu.id', 'i.userId')
    .select(eb => [
      'm.id',
      'f.label as flat',
      's.name as society',
      'm.role',
      eb.fn.coalesce('iu.name', 'i.name').as('invitedBy'),
    ])
    .where('m.phone', '=', eb =>
      eb.selectFrom('users').select('phone').where('id', '=', userId),
    )
    .where('m.status', '=', 'invited')
    .where('m.inviteExpiresAt', '>', sql<Date>`now()`)
    .orderBy('m.createdAt', 'desc')
    .execute();
}

// The open invite, locked, if it's for this user's number; NOT_FOUND otherwise (expired, answered,
// or someone else's).
async function lockInvite(
  trx: Transaction<DB>,
  userId: string,
  inviteId: string,
) {
  const invite = await trx
    .selectFrom('memberships')
    .select(['id', 'flatId', 'name', 'invitedByMemberId'])
    .where('id', '=', inviteId)
    .where('status', '=', 'invited')
    .where('userId', 'is', null)
    .where('inviteExpiresAt', '>', sql<Date>`now()`)
    .where('phone', '=', phoneOf(userId))
    .forUpdate()
    .executeTakeFirst();
  if (!invite) {
    throw new AppError('NOT_FOUND');
  }
  return invite;
}

// Who to tell about the answer: the inviter's account, the flat's label.
async function answerContext(
  trx: Transaction<DB>,
  invite: { flatId: string; invitedByMemberId: string | null },
) {
  const [flat, inviter] = await Promise.all([
    trx
      .selectFrom('flats')
      .select('label')
      .where('id', '=', invite.flatId)
      .executeTakeFirstOrThrow(),
    invite.invitedByMemberId
      ? trx
          .selectFrom('memberships')
          .select('userId')
          .where('id', '=', invite.invitedByMemberId)
          .where('status', '=', 'active')
          .executeTakeFirst()
      : undefined,
  ]);
  return {
    flatId: invite.flatId,
    flat: flat.label,
    inviterUserId: inviter?.userId ?? null,
  };
}

// Joins the flat.
export function acceptInvite(db: Database, userId: string, inviteId: string) {
  return db.transaction().execute(async trx => {
    const invite = await lockInvite(trx, userId, inviteId);
    await trx
      .updateTable('memberships')
      .set({ userId, status: 'active', inviteExpiresAt: null })
      .where('id', '=', invite.id)
      .execute();
    return answerContext(trx, invite);
  });
}

// "Not me": the invite is closed (archived as declined) and no longer counts.
export function declineInvite(db: Database, userId: string, inviteId: string) {
  return db.transaction().execute(async trx => {
    const invite = await lockInvite(trx, userId, inviteId);
    const context = await answerContext(trx, invite);
    await trx
      .updateTable('memberships')
      .set({
        status: 'declined',
        archivedAt: sql<Date>`now()`,
        inviteExpiresAt: null,
      })
      .where('id', '=', invite.id)
      .execute();
    return { ...context, addedAs: invite.name };
  });
}
