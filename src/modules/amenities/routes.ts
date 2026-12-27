import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { memberOfSociety } from '../../lib/access.js';
import { cursorAt, decodeCursor, page } from '../../lib/cursor.js';
import {
  flatItemParams,
  flatParams,
  pageQuery,
  societyItemParams,
  societyParams,
} from '../../lib/schemas.js';
import { addDays, today } from '../../lib/time.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import { callerIn } from '../households/members.js';
import {
  amenityFor,
  bookAmenity,
  BOOK_AHEAD_DAYS,
  bookedDays,
  freeDays,
  MAX_BOOKING_DAYS,
  selectBookings,
  toBooking,
  cancelBooking,
  checkDays,
  quote,
} from './bookings.js';
import {
  amenitiesResponse,
  availabilityQuery,
  availabilityResponse,
  bookingsPage,
  cancelBookingResponse,
  daysBody,
  newBookingBody,
  newBookingResponse,
  quoteSchema,
} from './schemas.js';

// Amenities tab: the society's amenities, which days are free, the price, booking, My bookings
// and cancelling. The booking rules are in bookings.ts.
export const amenityRoutes: FastifyPluginAsyncZod = app => {
  const { db, payments: gateway } = app;

  app.get(
    '/societies/:societyId/amenities',
    {
      onRequest: requireResident,
      schema: {
        params: societyParams,
        response: { 200: amenitiesResponse },
      },
    },
    async request => {
      const [, rows] = await Promise.all([
        memberOfSociety(db, residentOf(request).id, request.params.societyId),
        db
          .selectFrom('amenities')
          .select([
            'id',
            'name',
            'icon',
            'pricePerDay',
            'details',
            'bookable',
            'openHours',
          ])
          .where('societyId', '=', request.params.societyId)
          .orderBy('bookable', 'desc')
          .orderBy('name')
          .execute(),
      ]);
      const free = await freeDays(db, rows);
      return {
        amenities: rows.map(row => ({
          ...row,
          openHours: row.openHours ?? undefined,
          ...(free.get(row.id) ?? { freeToday: true, nextFreeDay: null }),
        })),
        rules: { bookAheadDays: BOOK_AHEAD_DAYS, maxDays: MAX_BOOKING_DAYS },
      };
    },
  );

  // Days taken by anyone (confirmed, or held by someone paying right now), for the calendar.
  app.get(
    '/societies/:societyId/amenities/:id/availability',
    {
      onRequest: requireResident,
      schema: {
        params: societyItemParams,
        querystring: availabilityQuery,
        response: { 200: availabilityResponse },
      },
    },
    async request => {
      const amenity = await amenityFor(
        db,
        residentOf(request).id,
        request.params.societyId,
        request.params.id,
      );
      const from = request.query.from ?? today();
      const to = request.query.to ?? addDays(today(), BOOK_AHEAD_DAYS);
      return { bookedDays: await bookedDays(db, amenity.id, from, to) };
    },
  );

  app.post(
    '/societies/:societyId/amenities/:id/quote',
    {
      onRequest: requireResident,
      schema: {
        params: societyItemParams,
        body: daysBody,
        response: { 200: quoteSchema },
      },
    },
    async request => {
      const amenity = await amenityFor(
        db,
        residentOf(request).id,
        request.params.societyId,
        request.params.id,
      );
      checkDays(request.body.startDay, request.body.endDay);
      return quote(
        amenity.pricePerDay,
        request.body.startDay,
        request.body.endDay,
      );
    },
  );

  // A retry with the same clientId returns the same booking.
  app.post(
    '/societies/:societyId/amenities/:id/bookings',
    {
      onRequest: requireResident,
      schema: {
        params: societyItemParams,
        body: newBookingBody,
        response: { 201: newBookingResponse },
      },
    },
    async (request, reply) => {
      const booking = await bookAmenity(db, gateway, {
        ...request.body,
        userId: residentOf(request).id,
        societyId: request.params.societyId,
        amenityId: request.params.id,
      });
      return reply.status(201).send(booking);
    },
  );

  // My bookings: upcoming and past. Holds that ran out without payment don't show.
  app.get(
    '/flats/:flatId/bookings',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        querystring: pageQuery,
        response: { 200: bookingsPage },
      },
    },
    async request => {
      const { flatId } = request.params;
      const { limit, cursor } = request.query;
      const after = decodeCursor(cursor, cursorAt.day);
      let query = selectBookings(db)
        .where('b.flatId', '=', flatId)
        .where(eb =>
          eb.or([
            eb('b.status', '!=', 'held'),
            eb('b.holdExpiresAt', '>', sql<Date>`now()`),
          ]),
        );
      if (after) {
        query = query.where(eb =>
          eb(
            eb.refTuple('b.startDay', 'b.id'),
            '<',
            eb.tuple(after.at, after.id),
          ),
        );
      }
      const { id: userId } = residentOf(request);
      const [, rows] = await Promise.all([
        callerIn(db, userId, flatId),
        query
          .orderBy('b.startDay', 'desc')
          .orderBy('b.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, row => row.startDay);
      return { bookings: items.map(row => toBooking(row, userId)), nextCursor };
    },
  );

  app.post(
    '/flats/:flatId/bookings/:id/cancel',
    {
      onRequest: requireResident,
      schema: {
        params: flatItemParams,
        response: { 200: cancelBookingResponse },
      },
    },
    async request => {
      const booking = await cancelBooking(
        db,
        gateway,
        residentOf(request).id,
        request.params.flatId,
        request.params.id,
      );
      return { booking, refund: booking.refund };
    },
  );

  return Promise.resolve();
};
