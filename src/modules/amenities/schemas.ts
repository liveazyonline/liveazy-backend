import { z } from 'zod';
import { clientId, day, paged } from '../../lib/schemas.js';
import { orderSchema } from '../dues/schemas.js';

// Amenities tab: the list, free days, price quotes, bookings.

export const amenitiesResponse = z.object({
  amenities: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      icon: z.string(),
      pricePerDay: z.number().int(),
      details: z.string(),
      bookable: z.boolean(),
      openHours: z.string().optional(),
      // For the row's "Available today" / "Free from 12 Oct": today is free, else the next free
      // day within the booking window (null when none, or not bookable).
      freeToday: z.boolean(),
      nextFreeDay: z.string().nullable(),
    }),
  ),
  // The booking rules, so the app's calendar and checks follow the server.
  rules: z.object({
    bookAheadDays: z.number().int(),
    maxDays: z.number().int(),
  }),
});

export const availabilityQuery = z.object({
  from: day.optional(),
  to: day.optional(),
});

export const availabilityResponse = z.object({
  bookedDays: z.array(z.string()),
});

export const daysBody = z.object({ startDay: day, endDay: day });

export const quoteSchema = z.object({
  days: z.number().int(),
  amount: z.number().int(),
  platformFee: z.number().int(),
  gst: z.number().int(),
  total: z.number().int(),
  // The rates behind the fee lines, in percent (0.2 and 18), for their labels.
  platformFeePercent: z.number(),
  gstPercent: z.number(),
});

export const bookingSchema = z.object({
  id: z.uuid(),
  amenityId: z.uuid(),
  amenityName: z.string(),
  startDay: z.string(),
  endDay: z.string(),
  days: z.number().int(),
  total: z.number().int(),
  status: z.enum(['held', 'confirmed', 'cancelled']),
  // Only the person who made the booking can cancel it; others in the flat see it without Cancel.
  bookedByMe: z.boolean(),
  // Whether the signed-in person can cancel it now (the server's rule; the app just follows it).
  cancellable: z.boolean(),
  // Cancelled after payment: what is being refunded.
  refund: z.number().int().optional(),
  // A held booking (waiting for payment): its payment, to reopen, and when the hold runs out.
  paymentId: z.uuid().nullable(),
  holdExpiresAt: z.string().nullable(),
});

export const newBookingBody = daysBody.extend({ flatId: z.uuid(), clientId });

// payment is null for a free amenity (confirmed at once).
export const newBookingResponse = z.object({
  booking: bookingSchema,
  payment: orderSchema.nullable(),
});

export const bookingsPage = paged('bookings', bookingSchema);

export const cancelBookingResponse = z.object({
  booking: bookingSchema,
  refund: z.number().int().optional(),
});
