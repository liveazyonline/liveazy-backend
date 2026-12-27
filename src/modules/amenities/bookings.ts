import { sql, type ExpressionBuilder } from 'kysely';
import type { Database } from '../../db/database.js';
import type { DB } from '../../db/schema.js';
import { memberOfSociety } from '../../lib/access.js';
import { AppError } from '../../lib/errors.js';
import type { PaymentGateway } from '../../lib/payments.js';
import { addDays, daysBetween, today } from '../../lib/time.js';
import { callerIn } from '../households/members.js';
import { lockAmenity } from '../payments/settle.js';

// Amenity bookings: the days are held while the resident pays, then confirmed by the payment.
// Refunds: cancelled by the resident before the first day, or by the society admin until the last day
// is over; what was paid minus the gateway's refund charge goes back.
const HOLD_MINUTES = 10;
export const BOOK_AHEAD_DAYS = 365;
export const MAX_BOOKING_DAYS = 14;
const PLATFORM_FEE_PERCENT = 0.2;
const GST_PERCENT = 18;

// Platform fee 0.2% of the amount; GST 18% of amount + fee; each rounded to the rupee.
export function quote(pricePerDay: number, startDay: string, endDay: string) {
  const days = daysBetween(startDay, endDay) + 1;
  const amount = pricePerDay * days;
  const platformFee = Math.round((amount * PLATFORM_FEE_PERCENT) / 100);
  const gst = Math.round(((amount + platformFee) * GST_PERCENT) / 100);
  return {
    days,
    amount,
    platformFee,
    gst,
    total: amount + platformFee + gst,
    platformFeePercent: PLATFORM_FEE_PERCENT,
    gstPercent: GST_PERCENT,
  };
}

// From today, within the booking window, at most MAX_BOOKING_DAYS long.
export function checkDays(startDay: string, endDay: string) {
  if (
    startDay < today() ||
    endDay < startDay ||
    endDay > addDays(today(), BOOK_AHEAD_DAYS) ||
    daysBetween(startDay, endDay) >= MAX_BOOKING_DAYS
  ) {
    throw new AppError('INVALID_DAYS');
  }
}

// A booking that takes its days: confirmed, or held by someone paying right now.
const takesDays = (eb: ExpressionBuilder<DB, 'bookings'>) =>
  eb.or([
    eb('status', '=', 'confirmed'),
    eb.and([
      eb('status', '=', 'held'),
      eb('holdExpiresAt', '>', sql<Date>`now()`),
    ]),
  ]);

// The society's amenity, if the caller lives in that society (checked alongside the read).
export async function amenityFor(
  db: Database,
  userId: string,
  societyId: string,
  amenityId: string,
) {
  const [, amenity] = await Promise.all([
    memberOfSociety(db, userId, societyId),
    db
      .selectFrom('amenities')
      .selectAll()
      .where('id', '=', amenityId)
      .where('societyId', '=', societyId)
      .executeTakeFirst(),
  ]);
  if (!amenity) {
    throw new AppError('NOT_FOUND');
  }
  return amenity;
}

// Every day from `from` to `to` that some booking takes, sorted, for the calendar.
export async function bookedDays(
  db: Database,
  amenityId: string,
  from: string,
  to: string,
) {
  const rows = await db
    .selectFrom('bookings')
    .select(['startDay', 'endDay'])
    .where('amenityId', '=', amenityId)
    .where(takesDays)
    .where('startDay', '<=', to)
    .where('endDay', '>=', from)
    .execute();
  const days = new Set<string>();
  for (const row of rows) {
    for (let day = row.startDay; day <= row.endDay; day = addDays(day, 1)) {
      if (day >= from && day <= to) {
        days.add(day);
      }
    }
  }
  return [...days].sort();
}

// Bookings as the app shows them.
export function selectBookings(db: Database) {
  return db
    .selectFrom('bookings as b')
    .innerJoin('amenities as a', 'a.id', 'b.amenityId')
    .leftJoin('payments as p', 'p.bookingId', 'b.id')
    .select([
      'b.id',
      'b.amenityId',
      'a.name as amenityName',
      'b.startDay',
      'b.endDay',
      'b.total',
      'b.status',
      'b.refund',
      'b.holdExpiresAt',
      'b.userId',
      'p.id as paymentId',
    ]);
}

type BookingRow = Awaited<
  ReturnType<ReturnType<typeof selectBookings>['executeTakeFirstOrThrow']>
>;

// `viewerId`: the signed-in user, who may cancel only what they booked themselves.
export function toBooking(row: BookingRow, viewerId: string) {
  const held = row.status === 'held';
  const mine = row.userId === viewerId;
  return {
    id: row.id,
    amenityId: row.amenityId,
    amenityName: row.amenityName,
    startDay: row.startDay,
    endDay: row.endDay,
    days: daysBetween(row.startDay, row.endDay) + 1,
    total: row.total,
    status: row.status,
    bookedByMe: mine,
    // Only the person who booked can cancel: a waiting hold any time, a paid booking until its
    // first day.
    cancellable:
      mine && (held || (row.status === 'confirmed' && row.startDay > today())),
    refund: row.refund ?? undefined,
    paymentId: held ? row.paymentId : null,
    holdExpiresAt: held ? (row.holdExpiresAt?.toISOString() ?? null) : null,
  };
}

export async function bookingById(db: Database, id: string, viewerId: string) {
  return toBooking(
    await selectBookings(db).where('b.id', '=', id).executeTakeFirstOrThrow(),
    viewerId,
  );
}

type FreeDays = { freeToday: boolean; nextFreeDay: string | null };

// For each amenity: is today free, and if not, the next free day within the booking window.
export async function freeDays(
  db: Database,
  amenities: { id: string; bookable: boolean }[],
) {
  const day = today();
  const rows = amenities.length
    ? await db
        .selectFrom('bookings')
        .select(['amenityId', 'startDay', 'endDay'])
        .where(
          'amenityId',
          'in',
          amenities.map(amenity => amenity.id),
        )
        .where(takesDays)
        .where('endDay', '>=', day)
        .where('startDay', '<=', addDays(day, BOOK_AHEAD_DAYS))
        .execute()
    : [];
  const taken = new Map<string, Set<string>>();
  for (const row of rows) {
    const days = taken.get(row.amenityId) ?? new Set<string>();
    for (let d = row.startDay; d <= row.endDay; d = addDays(d, 1)) {
      days.add(d);
    }
    taken.set(row.amenityId, days);
  }
  const result = new Map<string, FreeDays>();
  for (const { id, bookable } of amenities) {
    const days = taken.get(id) ?? new Set<string>();
    let summary: FreeDays = { freeToday: true, nextFreeDay: null };
    if (bookable && days.has(day)) {
      summary = { freeToday: false, nextFreeDay: null };
      for (let i = 1; i <= BOOK_AHEAD_DAYS; i++) {
        const next = addDays(day, i);
        if (!days.has(next)) {
          summary = { freeToday: false, nextFreeDay: next };
          break;
        }
      }
    }
    result.set(id, summary);
  }
  return result;
}

// A booking with the order still open for it (null for a free or already settled one).
async function existingBooking(
  db: Database,
  bookingId: string,
  viewerId: string,
) {
  const [payment, booking] = await Promise.all([
    db
      .selectFrom('payments')
      .select(['id', 'orderId', 'gateway', 'amount'])
      .where('bookingId', '=', bookingId)
      .where('status', '=', 'pending')
      // Online payments always have an order.
      .where('orderId', 'is not', null)
      .$narrowType<{ orderId: string }>()
      .executeTakeFirst(),
    bookingById(db, bookingId, viewerId),
  ]);
  return {
    booking,
    payment: payment ? { paymentId: payment.id, ...payment } : null,
  };
}

export type NewBooking = {
  userId: string;
  societyId: string;
  amenityId: string;
  flatId: string;
  startDay: string;
  endDay: string;
  clientId: string;
};

// Holds the days for HOLD_MINUTES and opens a gateway order; the payment confirms the booking. A
// free amenity is confirmed at once (payment null). A retry with the same clientId returns the
// same booking.
export async function bookAmenity(
  db: Database,
  gateway: PaymentGateway,
  request: NewBooking,
) {
  const { userId, flatId, startDay, endDay, clientId } = request;
  const [amenity, caller] = await Promise.all([
    amenityFor(db, userId, request.societyId, request.amenityId),
    callerIn(db, userId, flatId),
  ]);
  if (amenity.societyId !== caller.societyId) {
    throw new AppError('NOT_FOUND');
  }

  const repeat = await db
    .selectFrom('bookings')
    .select('id')
    .where('userId', '=', userId)
    .where('clientId', '=', clientId)
    .executeTakeFirst();
  if (repeat) {
    return existingBooking(db, repeat.id, userId);
  }
  // Paying for these very days already (closed checkout, tapped Book again): same booking, same
  // order, not a "days taken" from their own hold.
  const own = await db
    .selectFrom('bookings')
    .select('id')
    .where('amenityId', '=', amenity.id)
    .where('userId', '=', userId)
    .where('startDay', '=', startDay)
    .where('endDay', '=', endDay)
    .where('status', '=', 'held')
    .where('holdExpiresAt', '>', sql<Date>`now()`)
    .executeTakeFirst();
  if (own) {
    return existingBooking(db, own.id, userId);
  }

  if (!amenity.bookable) {
    throw new AppError('NOT_BOOKABLE');
  }
  checkDays(startDay, endDay);
  const price = quote(amenity.pricePerDay, startDay, endDay);
  const free = price.total === 0;
  const order = free ? null : await gateway.createOrder(price.total);

  const { bookingId, paymentId } = await db.transaction().execute(async trx => {
    await lockAmenity(trx, amenity.id);
    // Their own earlier hold on other, overlapping days (they changed their mind) is let go, so
    // it doesn't block them. Its order stays open: if it is paid late, settling confirms it or
    // refunds it when the days have gone.
    await trx
      .updateTable('bookings')
      .set({ status: 'cancelled' })
      .where('amenityId', '=', amenity.id)
      .where('userId', '=', userId)
      .where('status', '=', 'held')
      .where('startDay', '<=', endDay)
      .where('endDay', '>=', startDay)
      .execute();
    const taken = await trx
      .selectFrom('bookings')
      .select('id')
      .where('amenityId', '=', amenity.id)
      .where('startDay', '<=', endDay)
      .where('endDay', '>=', startDay)
      .where(takesDays)
      .executeTakeFirst();
    if (taken) {
      throw new AppError('DAYS_TAKEN');
    }
    const booking = await trx
      .insertInto('bookings')
      .values({
        societyId: caller.societyId,
        flatId,
        amenityId: amenity.id,
        memberId: caller.memberId,
        userId,
        startDay,
        endDay,
        amount: price.amount,
        platformFee: price.platformFee,
        gst: price.gst,
        total: price.total,
        status: free ? 'confirmed' : 'held',
        holdExpiresAt: free
          ? null
          : sql<Date>`now() + make_interval(mins => ${HOLD_MINUTES})`,
        clientId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const payment = order
      ? await trx
          .insertInto('payments')
          .values({
            societyId: caller.societyId,
            flatId,
            bookingId: booking.id,
            userId,
            amount: order.amount,
            gateway: order.gateway,
            orderId: order.orderId,
            clientId,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      : null;
    return { bookingId: booking.id, paymentId: payment?.id };
  });

  return {
    booking: await bookingById(db, bookingId, userId),
    payment: order && paymentId ? { paymentId, ...order } : null,
  };
}

// Cancels a booking; a paid one is refunded what was paid minus the gateway's charge for the refund
// (`refund` is what goes back, `refundFee` what was deducted). All in one transaction with the
// booking locked: two cancels can't both refund, and a refund the gateway refuses undoes the
// cancel (they can try again). Cancelling again changes nothing.
//   resident: only the person who made the booking, only before its first day
//   admin:    any confirmed booking of the society, until its last day is over; `reason` is kept
//             and shown to the resident
type CancelScope =
  | { who: 'resident'; userId: string; flatId: string }
  | { who: 'admin'; userId: string; societyId: string; reason?: string };

async function cancelLocked(
  db: Database,
  gateway: PaymentGateway,
  scope: CancelScope,
  bookingId: string,
) {
  return db.transaction().execute(async trx => {
    const current = await trx
      .selectFrom('bookings')
      .select(['id', 'status', 'startDay', 'endDay', 'total', 'userId'])
      .where('id', '=', bookingId)
      .$if(scope.who === 'resident', qb =>
        qb.where('flatId', '=', scope.who === 'resident' ? scope.flatId : ''),
      )
      .$if(scope.who === 'admin', qb =>
        qb.where(
          'societyId',
          '=',
          scope.who === 'admin' ? scope.societyId : '',
        ),
      )
      .forUpdate()
      .executeTakeFirst();
    if (!current) {
      throw new AppError('NOT_FOUND');
    }
    if (scope.who === 'resident' && current.userId !== scope.userId) {
      throw new AppError('NOT_YOUR_BOOKING');
    }
    if (current.status === 'cancelled') {
      return { done: false as const };
    }
    if (scope.who === 'admin' && current.status !== 'confirmed') {
      throw new AppError('CANT_CANCEL');
    }
    const lastDayOver =
      scope.who === 'admin'
        ? current.endDay < today()
        : current.startDay <= today();
    if (current.status === 'confirmed' && lastDayOver) {
      throw new AppError('CANT_CANCEL');
    }
    const paid = current.status === 'confirmed' && current.total > 0;
    const fee = paid ? gateway.refundFee(current.total) : 0;
    const refund = paid ? Math.max(0, current.total - fee) : 0;
    await trx
      .updateTable('bookings')
      .set({
        status: 'cancelled',
        refund: refund || null,
        refundFee: paid ? fee : null,
        cancelledByUserId: scope.who === 'admin' ? scope.userId : null,
        cancelReason:
          scope.who === 'admin' && scope.reason ? scope.reason : null,
      })
      .where('id', '=', current.id)
      .execute();
    if (refund) {
      const payment = await trx
        .selectFrom('payments')
        .select(['gatewayRef'])
        .where('bookingId', '=', current.id)
        .where('status', '=', 'paid')
        .executeTakeFirst();
      if (payment?.gatewayRef) {
        await gateway.refund(payment.gatewayRef, refund);
      }
    }
    return { done: true as const, refund, userId: current.userId };
  });
}

// The resident's cancel (before the first day, only their own booking).
export async function cancelBooking(
  db: Database,
  gateway: PaymentGateway,
  userId: string,
  flatId: string,
  bookingId: string,
) {
  await callerIn(db, userId, flatId);
  await cancelLocked(
    db,
    gateway,
    { who: 'resident', userId, flatId },
    bookingId,
  );
  return bookingById(db, bookingId, userId);
}

// The society admin's cancel. `done` is false when it was already cancelled.
export const cancelBookingAsAdmin = (
  db: Database,
  gateway: PaymentGateway,
  userId: string,
  societyId: string,
  bookingId: string,
  reason: string | undefined,
) =>
  cancelLocked(
    db,
    gateway,
    { who: 'admin', userId, societyId, reason },
    bookingId,
  );
