import type { FastifyBaseLogger } from 'fastify';
import type { Env } from '../config/env.js';
import type { Database } from '../db/database.js';
import type { App } from '../db/schema.js';
import type { Language } from './language.js';

// Push notifications to people's devices (the `devices` table). Pushes carry ids, never secrets;
// the apps fetch details over the API. Text is in each device's language.
export type PushType =
  | 'visitor_request'
  | 'visitor_arrived'
  | 'visitor_decided'
  | 'entry_replied'
  | 'sos_raised'
  | 'sos_acknowledged'
  | 'sos_cancelled'
  | 'sos_resolved'
  | 'booking_cancelled'
  | 'complaint_updated'
  | 'payment_received'
  | 'payment_not_found'
  | 'payment_reversed'
  | 'dues_reminder'
  | 'booking_confirmed'
  | 'flat_invite'
  | 'member_joined'
  | 'invite_declined'
  | 'test';

export type Push = {
  type: PushType;
  // Ids for the app (entryId, sosId…), sent as data. Anything about a flat also carries `flatId`,
  // so tapping it can switch the app to that flat first.
  data: Record<string, string>;
  // Visitor requests and SOS: the max-importance channel, time-sensitive on iOS.
  urgent?: boolean;
  text: (language: Language) => { title: string; body: string };
};

type Delivery = {
  pushToken: string;
  platform: 'ios' | 'android';
  title: string;
  body: string;
};

type Provider = (push: Push, deliveries: Delivery[]) => Promise<void>;

export type Notifier = {
  // Runs in the background, so the response never waits for the push provider; never throws (a
  // failed push must not fail the request that caused it). Recipients may still be loading.
  send(app: App, userIds: string[] | Promise<string[]>, push: Push): void;
  // Waits for pushes still going out (on shutdown).
  flush(): Promise<void>;
};

// Development only: prints what would be sent.
const logProvider =
  (log: FastifyBaseLogger): Provider =>
  (push, deliveries) => {
    log.info(
      {
        type: push.type,
        data: push.data,
        devices: deliveries.length,
        text: deliveries[0] && {
          title: deliveries[0].title,
          body: deliveries[0].body,
        },
      },
      'Push (log provider)',
    );
    return Promise.resolve();
  };

export function createNotifier(
  env: Env,
  db: Database,
  log: FastifyBaseLogger,
): Notifier {
  const providers: Record<Env['PUSH_PROVIDER'], () => Provider> = {
    log: () => logProvider(log),
  };
  const provider = providers[env.PUSH_PROVIDER]();
  const pending = new Set<Promise<void>>();

  const deliver = async (
    app: App,
    recipients: string[] | Promise<string[]>,
    push: Push,
  ) => {
    try {
      const userIds = await recipients;
      if (userIds.length === 0) {
        return;
      }
      const devices = await db
        .selectFrom('devices')
        .select(['pushToken', 'platform', 'language'])
        .where('app', '=', app)
        .where('userId', 'in', userIds)
        .execute();
      if (devices.length === 0) {
        return;
      }
      await provider(
        push,
        devices.map(device => ({
          pushToken: device.pushToken,
          platform: device.platform,
          ...push.text(device.language),
        })),
      );
    } catch (error) {
      log.error({ err: error, type: push.type }, 'Push not sent');
    }
  };

  return {
    send(app, recipients, push) {
      const delivery = deliver(app, recipients, push);
      pending.add(delivery);
      void delivery.finally(() => pending.delete(delivery));
    },
    async flush() {
      await Promise.all(pending);
    },
  };
}
