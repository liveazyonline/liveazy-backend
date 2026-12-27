import type { FastifyBaseLogger } from 'fastify';
import type { Env } from '../../config/env.js';
import type { App, OtpChannel } from '../../db/schema.js';
import type { Language } from '../../lib/language.js';

export type OtpMessage = {
  app: App;
  phone: string;
  code: string;
  channel: OtpChannel;
  // The app's language, for the message text.
  language: Language;
};

// Delivers a code on WhatsApp or SMS. One implementation per provider; the provider is chosen with
// OTP_PROVIDER. Throwing means "not sent": the caller tells the person to try again.
export type OtpSender = {
  send(message: OtpMessage): Promise<void>;
};

// Development only (refused in production by env validation): prints the code in the server log.
function logSender(log: FastifyBaseLogger): OtpSender {
  return {
    send({ app, phone, code, channel }) {
      log.info({ app, phone, channel, code }, 'OTP code (log provider)');
      return Promise.resolve();
    },
  };
}

export function createOtpSender(env: Env, log: FastifyBaseLogger): OtpSender {
  // One entry per OTP_PROVIDER value; adding a provider to the env enum makes this fail to compile
  // until it's implemented here.
  const senders: Record<Env['OTP_PROVIDER'], () => OtpSender> = {
    log: () => logSender(log),
  };
  return senders[env.OTP_PROVIDER]();
}
