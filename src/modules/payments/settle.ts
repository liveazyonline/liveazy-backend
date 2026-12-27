import { sql, type Transaction } from 'kysely';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from '../../db/database.js';
import type { DB } from '../../db/schema.js';
import type { GatewayResult, PaymentGateway } from '../../lib/payments.js';
import type { Notifier } from '../../lib/push.js';
import { flatUserIds } from '../../lib/access.js';
import { pushText } from '../../lib/push-text.js';
import { today } from '../../lib/time.js';
import { lockFlat, nextReceipt, reallocate } from '../dues/ledger.js';

// Serialises booking changes for one amenity (holding days, confirming them).
export async function lockAmenity(trx: Transaction<DB>, amenityId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`amenity:${amenityId}`}))`.execute(
    trx,
  );
}

// Applies the gateway's verdict to a payment, once: a second confirmation (webhook and app both,
// or a retry) finds it already settled and changes nothing. A paid bill is marked paid; a paid
// booking is confirmed, or, if its days were taken meanwhile, cancelled and refunded in full.
export async function settlePayment(
  deps: {
    db: Database;
    gateway: PaymentGateway;
    notifier: Notifier;
    log: FastifyBaseLogger;
  },
  result: GatewayResult,
) {
  const { db, gateway, notifier, log } = deps;
  const settled = await db.transaction().execute(async trx => {
    const payment = await trx
      .selectFrom('payments')
      .selectAll()
      .where('orderId', '=', result.orderId)
      .forUpdate()
      .executeTakeFirst();
    if (payment?.status !== 'pending') {
      return null;
    }
    if (!result.paid) {
      await trx
        .updateTable('payments')
        .set({ status: 'failed' })
        .where('id', '=', payment.id)
        .execute();
      if (payment.bookingId) {
        await trx
          .updateTable('bookings')
          .set({ status: 'cancelled' })
          .where('id', '=', payment.bookingId)
          .where('status', '=', 'held')
          .execute();
      }
      return null;
    }
    // Maintenance: a receipt number, and the payment goes to the flat's oldest bills first.
    const maintenance = !payment.bookingId;
    if (maintenance) {
      await lockFlat(trx, payment.flatId);
    }
    await trx
      .updateTable('payments')
      .set({
        status: 'paid',
        paidAt: sql<Date>`now()`,
        paidOn: today(),
        gatewayRef: result.gatewayRef,
        method: result.method,
        receiptNo: maintenance
          ? await nextReceipt(trx, payment.societyId)
          : null,
      })
      .where('id', '=', payment.id)
      .execute();
    if (maintenance) {
      await reallocate(trx, payment.flatId);
      return { payment, booking: null, refunded: false };
    }
    const bookingId = payment.bookingId;
    if (!bookingId) {
      return null;
    }
    const booking = await trx
      .selectFrom('bookings')
      .select(['amenityId', 'startDay', 'endDay'])
      .where('id', '=', bookingId)
      .executeTakeFirstOrThrow();
    await lockAmenity(trx, booking.amenityId);
    const clash = await trx
      .selectFrom('bookings')
      .select('id')
      .where('amenityId', '=', booking.amenityId)
      .where('status', '=', 'confirmed')
      .where('id', '!=', bookingId)
      .where('startDay', '<=', booking.endDay)
      .where('endDay', '>=', booking.startDay)
      .executeTakeFirst();
    await trx
      .updateTable('bookings')
      .set(
        clash
          ? { status: 'cancelled', refund: payment.amount }
          : { status: 'confirmed', holdExpiresAt: null },
      )
      .where('id', '=', bookingId)
      .execute();
    return { payment, booking: bookingId, refunded: !!clash };
  });

  if (!settled) {
    return;
  }
  const { payment } = settled;
  if (settled.refunded && result.gatewayRef) {
    await gateway
      .refund(result.gatewayRef, payment.amount)
      .catch((error: unknown) => {
        log.error({ err: error, paymentId: payment.id }, 'Refund failed');
      });
    return;
  }
  // The response doesn't wait for the notification.
  notifySettled(db, notifier, payment, settled.booking).catch(
    (error: unknown) => {
      log.error({ err: error, paymentId: payment.id }, 'Push not sent');
    },
  );
}

async function notifySettled(
  db: Database,
  notifier: Notifier,
  payment: { id: string; flatId: string; amount: number },
  bookingId: string | null,
) {
  const flat = await db
    .selectFrom('flats')
    .select('label')
    .where('id', '=', payment.flatId)
    .executeTakeFirstOrThrow();
  if (bookingId) {
    const booking = await db
      .selectFrom('bookings as b')
      .innerJoin('amenities as a', 'a.id', 'b.amenityId')
      .select(['a.name', 'b.startDay', 'b.endDay', 'b.userId'])
      .where('b.id', '=', bookingId)
      .executeTakeFirstOrThrow();
    notifier.send('resident', booking.userId ? [booking.userId] : [], {
      type: 'booking_confirmed',
      data: { bookingId, flatId: payment.flatId },
      text: pushText('bookingConfirmed', {
        amenity: booking.name,
        flat: flat.label,
        days:
          booking.startDay === booking.endDay
            ? booking.startDay
            : `${booking.startDay} – ${booking.endDay}`,
      }),
    });
    return;
  }
  notifier.send('resident', flatUserIds(db, payment.flatId), {
    type: 'payment_received',
    data: { paymentId: payment.id, flatId: payment.flatId },
    text: pushText('paymentReceived', {
      amount: payment.amount.toLocaleString('en-IN'),
      flat: flat.label,
    }),
  });
}
