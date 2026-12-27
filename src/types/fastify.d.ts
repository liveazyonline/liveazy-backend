import type { Env } from '../config/env.js';
import type { Database } from '../db/database.js';
import type { FileStore } from '../lib/files.js';
import type { PaymentGateway } from '../lib/payments.js';
import type { Storage } from '../lib/storage.js';
import type { Notifier } from '../lib/push.js';
import type { OtpSender } from '../modules/auth/otp-sender.js';
import type { Account } from '../modules/auth/tokens.js';

declare module 'fastify' {
  interface FastifyInstance {
    env: Env;
    db: Database;
    otpSender: OtpSender;
    files: FileStore;
    // null in development without R2.
    storage: Storage | null;
    notifier: Notifier;
    payments: PaymentGateway;
  }

  interface FastifyRequest {
    // The signed-in resident / guard, set by the auth hooks on protected routes.
    account: Account | null;
  }
}
