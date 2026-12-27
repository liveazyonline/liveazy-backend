import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Database } from '../../db/database.js';
import { adminAt } from '../../lib/access.js';
import { cursorAt, decodeCursor, page } from '../../lib/cursor.js';
import { AppError } from '../../lib/errors.js';
import { pushText } from '../../lib/push-text.js';
import { societyItemParams, societyParams } from '../../lib/schemas.js';
import { today } from '../../lib/time.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';
import { cancelBookingAsAdmin } from '../amenities/bookings.js';

// The amenities page: the society's amenities (price, rules, open or closed) and its bookings,
// which the admin can cancel (a paid one is refunded minus the gateway's charge).
const amenity = z.object({
  id: z.uuid(),
  name: z.string(),
  price: z.number().int(),
  // Prices are per day.
  priceUnit: z.literal('day'),
  description: z.string(),
  state: z.enum(['available', 'closed', 'maintenance']),
  maintenanceUntil: z.string().nullable(),
});

const amenityChanges = z.object({
  price: z.number().int().min(0).max(1_000_000),
  description: z.string().trim().min(1).max(300),
  state: z.enum(['available', 'closed', 'maintenance']),
  maintenanceUntil: z.iso.date().nullable(),
});

const booking = z.object({
  id: z.uuid(),
  amenity: z.string(),
  flat: z.string(),
  startDay: z.string(),
  endDay: z.string(),
  amount: z.number().int(),
  payment: z.enum(['paid', 'not_needed']),
  status: z.enum(['confirmed', 'cancelled']),
  cancellable: z.boolean(),
  refundFee: z.number().int().nullable(),
  refund: z.number().int().nullable(),
  cancelReason: z.string().nullable(),
});

const bookingsQuery = z.object({
  when: z.enum(['upcoming', 'past']).default('upcoming'),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const cancelBody = z.object({
  reason: z.string().trim().max(120).optional(),
});

// Confirmed bookings, and cancelled ones that had been confirmed (free, or paid). Holds that were
// never paid are left out.
function bookingRows(db: Database) {
  return db
    .selectFrom('bookings as b')
    .innerJoin('amenities as a', 'a.id', 'b.amenityId')
    .innerJoin('flats as f', 'f.id', 'b.flatId')
    .select([
      'b.id',
      'b.societyId',
      'a.name as amenity',
      'f.label as flat',
      'b.startDay',
      'b.endDay',
      'b.total',
      'b.status',
      'b.refund',
      'b.refundFee',
      'b.cancelReason',
    ])
    .where(eb =>
      eb.or([
        eb('b.status', '=', 'confirmed'),
        eb.and([
          eb('b.status', '=', 'cancelled'),
          eb.or([
            eb('b.total', '=', 0),
            eb.exists(
              eb
                .selectFrom('payments as p')
                .select('p.id')
                .whereRef('p.bookingId', '=', 'b.id')
                .where('p.status', '=', 'paid'),
            ),
          ]),
        ]),
      ]),
    );
}

type Row = Awaited<
  ReturnType<ReturnType<typeof bookingRows>['executeTakeFirstOrThrow']>
>;

export const amenityAdminRoutes: FastifyPluginAsyncZod = app => {
  const { db, payments: gateway, notifier } = app;

  const toBooking = (row: Row) => {
    const paid = row.total > 0;
    const confirmed = row.status === 'confirmed';
    return {
      id: row.id,
      amenity: row.amenity,
      flat: row.flat,
      startDay: row.startDay,
      endDay: row.endDay,
      amount: row.total,
      payment: paid ? ('paid' as const) : ('not_needed' as const),
      status: confirmed ? ('confirmed' as const) : ('cancelled' as const),
      cancellable: confirmed && row.endDay >= today(),
      // What the gateway will charge to refund it (while open), or did charge (once cancelled).
      refundFee: confirmed
        ? paid
          ? gateway.refundFee(row.total)
          : null
        : row.refundFee,
      refund: row.refund,
      cancelReason: row.cancelReason,
    };
  };

  const amenityRow = (societyId: string, id?: string) =>
    db
      .selectFrom('amenities')
      .select([
        'id',
        'name',
        'pricePerDay',
        'details',
        'state',
        'maintenanceUntil',
      ])
      .where('societyId', '=', societyId)
      .$if(id !== undefined, qb => qb.where('id', '=', id ?? ''));

  const toAmenity = (row: {
    id: string;
    name: string;
    pricePerDay: number;
    details: string;
    state: 'available' | 'closed' | 'maintenance';
    maintenanceUntil: string | null;
  }) => ({
    id: row.id,
    name: row.name,
    price: row.pricePerDay,
    priceUnit: 'day' as const,
    description: row.details,
    state: row.state,
    maintenanceUntil: row.maintenanceUntil,
  });

  app.get(
    '/societies/:societyId/amenities',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        response: { 200: z.object({ amenities: z.array(amenity) }) },
      },
    },
    async request => {
      const { societyId } = request.params;
      const [, rows] = await Promise.all([
        adminAt(db, adminOf(request).id, societyId),
        amenityRow(societyId).orderBy('name').execute(),
      ]);
      return { amenities: rows.map(toAmenity) };
    },
  );

  app.patch(
    '/societies/:societyId/amenities/:id',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyItemParams,
        body: amenityChanges,
        response: { 200: amenity },
      },
    },
    async request => {
      const { societyId, id } = request.params;
      const { price, description, state, maintenanceUntil } = request.body;
      await adminAt(db, adminOf(request).id, societyId);
      // A reopening date only makes sense while under maintenance, and not in the past.
      if (maintenanceUntil && maintenanceUntil < today()) {
        throw new AppError('VALIDATION_FAILED', {
          fields: ['maintenanceUntil'],
        });
      }
      const updated = await db
        .updateTable('amenities')
        .set({
          pricePerDay: price,
          details: description,
          state,
          maintenanceUntil: state === 'maintenance' ? maintenanceUntil : null,
          // The apps book only while it is available.
          bookable: state === 'available',
        })
        .where('id', '=', id)
        .where('societyId', '=', societyId)
        .returning('id')
        .executeTakeFirst();
      if (!updated) {
        throw new AppError('NOT_FOUND');
      }
      return toAmenity(
        await amenityRow(societyId, id).executeTakeFirstOrThrow(),
      );
    },
  );

  app.get(
    '/societies/:societyId/amenities/bookings',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        querystring: bookingsQuery,
        response: {
          200: z.object({
            bookings: z.array(booking),
            nextCursor: z.string().nullable(),
          }),
        },
      },
    },
    async request => {
      const { societyId } = request.params;
      const { when, cursor, limit } = request.query;
      const after = decodeCursor(cursor, cursorAt.day);
      const upcoming = when === 'upcoming';
      const [, rows] = await Promise.all([
        adminAt(db, adminOf(request).id, societyId),
        bookingRows(db)
          .where('b.societyId', '=', societyId)
          .where('b.endDay', upcoming ? '>=' : '<', today())
          .$if(after !== null, qb =>
            qb.where(
              upcoming
                ? sql<boolean>`(b.start_day, b.id) > (${after?.at ?? ''}::date, ${after?.id ?? ''}::uuid)`
                : sql<boolean>`(b.start_day, b.id) < (${after?.at ?? ''}::date, ${after?.id ?? ''}::uuid)`,
            ),
          )
          .orderBy('b.startDay', upcoming ? 'asc' : 'desc')
          .orderBy('b.id', upcoming ? 'asc' : 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row => row.startDay);
      return { bookings: items.map(toBooking), nextCursor };
    },
  );

  app.post(
    '/societies/:societyId/amenities/bookings/:id/cancel',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyItemParams,
        body: cancelBody,
        response: { 200: booking },
      },
    },
    async request => {
      const { societyId, id } = request.params;
      const userId = adminOf(request).id;
      await adminAt(db, userId, societyId);
      const result = await cancelBookingAsAdmin(
        db,
        gateway,
        userId,
        societyId,
        id,
        request.body.reason,
      );
      const row = await bookingRows(db)
        .where('b.id', '=', id)
        .where('b.societyId', '=', societyId)
        .executeTakeFirst();
      // An unpaid hold the resident let go of isn't a booking the admin sees.
      if (!row) {
        throw new AppError('NOT_FOUND');
      }
      // Tell the person who booked, in their language.
      if (result.done && result.userId) {
        const day = (value: string) => value.split('-').reverse().join('-');
        const days =
          row.startDay === row.endDay
            ? day(row.startDay)
            : `${day(row.startDay)} – ${day(row.endDay)}`;
        const reason = request.body.reason ? ` (${request.body.reason})` : '';
        notifier.send('resident', [result.userId], {
          type: 'booking_cancelled',
          data: { bookingId: id },
          text: result.refund
            ? pushText('bookingCancelledRefund', {
                amenity: row.amenity,
                days,
                flat: row.flat,
                refund: String(result.refund),
                reason,
              })
            : pushText('bookingCancelled', {
                amenity: row.amenity,
                days,
                flat: row.flat,
                reason,
              }),
        });
      }
      return toBooking(row);
    },
  );

  return Promise.resolve();
};
