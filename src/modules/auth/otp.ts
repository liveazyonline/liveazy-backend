import { sql } from 'kysely';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import type { App, OtpChannel } from '../../db/schema.js';
import { hmacHex, randomOtp, sameHex } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import type { Language } from '../../lib/language.js';
import type { OtpSender } from './otp-sender.js';

// One-time codes for both apps. Only an HMAC of a code is stored; a new request expires the
// previous code; a used code is deleted; wrong tries are counted. Unused codes are kept for an
// hour (the hourly limit counts them, and a locked code must stay to keep the number locked), then
// deleted.
export const OTP_TTL_SECONDS = 5 * 60;
// The apps show this countdown before "Resend on WhatsApp" / "Send by SMS".
export const RESEND_AFTER_SECONDS = 30;
const MAX_CODES_PER_HOUR = 5;
const MAX_WRONG_TRIES = 5;

type Deps = { db: Database; env: Env; sender: OtpSender };

function hashCode(env: Env, app: App, phone: string, code: string) {
  return hmacHex(env.OTP_SECRET, `${app}:${phone}:${code}`);
}

export async function requestOtp(
  { db, env, sender }: Deps,
  input: {
    app: App;
    phone: string;
    channel: OtpChannel;
    language: Language;
    ip: string;
  },
) {
  const { app, phone, channel } = input;
  // Store review / test accounts accept a fixed code and are never sent one.
  const isTestPhone = env.OTP_TEST_PHONES.includes(phone);
  const code = isTestPhone ? env.OTP_TEST_CODE : randomOtp();

  const challengeId = await db.transaction().execute(async trx => {
    await trx
      .deleteFrom('otpChallenges')
      .where('createdAt', '<', sql<Date>`now() - interval '1 hour'`)
      .execute();
    // Serialise requests for the same number, so two at once can't both pass the limits below.
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`otp:${app}:${phone}`}))`.execute(
      trx,
    );
    const recent = await trx
      .selectFrom('otpChallenges')
      .select(['createdAt'])
      .where('app', '=', app)
      .where('phone', '=', phone)
      .where('createdAt', '>', sql<Date>`now() - interval '1 hour'`)
      .orderBy('createdAt', 'desc')
      .execute();

    const last = recent[0];
    if (last) {
      const elapsed = (Date.now() - last.createdAt.getTime()) / 1000;
      if (elapsed < RESEND_AFTER_SECONDS) {
        throw new AppError('RESEND_TOO_SOON', {
          retryAfterSeconds: Math.ceil(RESEND_AFTER_SECONDS - elapsed),
        });
      }
    }
    if (recent.length >= MAX_CODES_PER_HOUR) {
      throw new AppError('RATE_LIMITED');
    }

    // Only the newest code works.
    await trx
      .updateTable('otpChallenges')
      .set({ expiresAt: sql<Date>`now()` })
      .where('app', '=', app)
      .where('phone', '=', phone)
      .where('expiresAt', '>', sql<Date>`now()`)
      .execute();

    const created = await trx
      .insertInto('otpChallenges')
      .values({
        app,
        phone,
        channel,
        codeHash: hashCode(env, app, phone, code),
        expiresAt: sql<Date>`now() + make_interval(secs => ${OTP_TTL_SECONDS})`,
        ip: input.ip,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return created.id;
  });

  if (!isTestPhone) {
    try {
      await sender.send({
        app,
        phone,
        code,
        channel,
        language: input.language,
      });
    } catch (error) {
      // Not sent: remove it so it doesn't count against the person's limits.
      await db
        .deleteFrom('otpChallenges')
        .where('id', '=', challengeId)
        .execute();
      throw new AppError('OTP_SEND_FAILED', undefined, { cause: error });
    }
  }
  return { resendAfterSeconds: RESEND_AFTER_SECONDS };
}

// Checks a code and deletes it once it's right. Throws OTP_EXPIRED, TOO_MANY_ATTEMPTS or INVALID_OTP. A wrong try
// is committed before the error is thrown, so it always counts.
export async function verifyOtp(
  { db, env }: Pick<Deps, 'db' | 'env'>,
  input: { app: App; phone: string; code: string },
) {
  const { app, phone, code } = input;
  const outcome = await db.transaction().execute(async trx => {
    const challenge = await trx
      .selectFrom('otpChallenges')
      .select(['id', 'codeHash', 'attempts', 'expiresAt'])
      .where('app', '=', app)
      .where('phone', '=', phone)
      .orderBy('createdAt', 'desc')
      .limit(1)
      .forUpdate()
      .executeTakeFirst();

    if (!challenge || challenge.expiresAt.getTime() <= Date.now()) {
      return 'expired' as const;
    }
    if (challenge.attempts >= MAX_WRONG_TRIES) {
      return 'locked' as const;
    }
    if (!sameHex(hashCode(env, app, phone, code), challenge.codeHash)) {
      const attempts = challenge.attempts + 1;
      await trx
        .updateTable('otpChallenges')
        .set({ attempts })
        .where('id', '=', challenge.id)
        .execute();
      return attempts >= MAX_WRONG_TRIES
        ? ('locked' as const)
        : ('wrong' as const);
    }
    await trx
      .deleteFrom('otpChallenges')
      .where('id', '=', challenge.id)
      .execute();
    return 'ok' as const;
  });

  switch (outcome) {
    case 'expired':
      throw new AppError('OTP_EXPIRED');
    case 'locked':
      throw new AppError('TOO_MANY_ATTEMPTS');
    case 'wrong':
      throw new AppError('INVALID_OTP');
    case 'ok':
      return;
  }
}
