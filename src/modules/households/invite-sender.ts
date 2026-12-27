import type { FastifyBaseLogger } from 'fastify';
import type { Env } from '../../config/env.js';
import type { Language } from '../../lib/language.js';

export type InviteMessage = {
  phone: string;
  // Who added them, and where to.
  inviterName: string;
  flat: string;
  society: string;
  // The inviter's app language, for the message text.
  language: Language;
};

// Sends the WhatsApp invite ("Aman added you to A-1204, Sunrise Heights on LivEazy…"). Uses the
// same provider as OTP codes (OTP_PROVIDER). Throwing means "not sent".
export type InviteSender = {
  send(message: InviteMessage): Promise<void>;
};

// Development only: prints the invite in the server log.
function logSender(log: FastifyBaseLogger): InviteSender {
  return {
    send(message) {
      log.info(message, 'Invite (log provider)');
      return Promise.resolve();
    },
  };
}

export function createInviteSender(
  env: Env,
  log: FastifyBaseLogger,
): InviteSender {
  const senders: Record<Env['OTP_PROVIDER'], () => InviteSender> = {
    log: () => logSender(log),
  };
  return senders[env.OTP_PROVIDER]();
}
