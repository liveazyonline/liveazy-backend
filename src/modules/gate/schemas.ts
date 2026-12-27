import { z } from 'zod';
import { indianMobile } from '../../lib/phone.js';
import {
  clientBody,
  pageQuery,
  paged,
  societyParams,
} from '../../lib/schemas.js';

// Gate entries and gate passes as both apps see them (guard app GateEntry, resident app Visitors),
// and the guard-side request shapes.

export const entryKind = z.enum(['guest', 'delivery', 'cab', 'service']);
export const entryStatus = z.enum(['waiting', 'approved', 'denied']);

export const entrySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: entryKind,
  flat: z.string(),
  vehicle: z.string().optional(),
  photoUrl: z.string().optional(),
  status: entryStatus,
  // Who answered: the flat member, or the resident whose gate pass it was.
  decidedBy: z.string().optional(),
  arrivedAt: z.string(),
  leftAt: z.string().optional(),
});

// Guard app: an entry is a visitor (the shape both apps share, plus `type`) or a resident walking in.
export const guardVisitorEntrySchema = entrySchema.extend({
  type: z.literal('visitor'),
});
export const guardResidentEntrySchema = z.object({
  type: z.literal('resident'),
  id: z.uuid(),
  name: z.string(),
  flat: z.string(),
  role: z.enum(['owner', 'tenant', 'resident']),
  arrivedAt: z.string(),
});
export const guardEntrySchema = z.discriminatedUnion('type', [
  guardVisitorEntrySchema,
  guardResidentEntrySchema,
]);

export const entriesPage = paged('entries', guardEntrySchema).extend({
  // The server's clock, so the app can show "as of" without trusting the phone's.
  serverTime: z.string(),
});

export const passSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  phone: z.string().optional(),
  kind: entryKind,
  startDay: z.string(),
  endDay: z.string(),
  from: z.number().int(),
  to: z.number().int(),
  qrToken: z.string(),
  code: z.string(),
  usedAt: z.string().optional(),
});

const datetime = z.iso.datetime({ offset: true });

// The one entries list (Gate tab: `hours=2`; Log tab: `from` / `to` + filters), newest first.
// `kind` and `status` only exist on visitors, so they leave residents out.
export const entryFeedQuery = pageQuery
  .extend({
    hours: z.coerce.number().int().min(1).max(168).optional(),
    from: datetime.optional(),
    to: datetime.optional(),
    type: z.enum(['visitor', 'resident']).optional(),
    kind: entryKind.optional(),
    status: entryStatus.optional(),
    search: z.string().trim().max(40).optional(),
  })
  .refine(
    query =>
      !(
        query.hours !== undefined &&
        (query.from !== undefined || query.to !== undefined)
      ),
    {
      message: 'Use hours or from / to, not both',
      path: ['hours'],
    },
  );

export const newEntryBody = clientBody.extend({
  kind: entryKind,
  name: z.string().trim().min(1).max(80),
  phone: indianMobile,
  block: z.string().trim().max(20).optional(),
  flat: z.string().trim().min(1).max(20),
  vehicle: z.string().max(20).optional(),
  // From the photo upload link (POST …/visitor-photos), after the app has uploaded the JPEG.
  photoKey: z.string().regex(/^visitors\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/),
});

export const passCheckBody = z.union([
  z.object({ qr: z.string().min(1).max(200) }),
  z.object({ code: z.string().regex(/^\d{6}$/) }),
]);

export const passCheckResponse = z.object({
  result: z.enum(['allowed', 'notYet', 'expired', 'used', 'notValid']),
  passId: z.uuid().optional(),
  holder: z
    .object({
      type: z.enum(['visitor', 'resident']),
      name: z.string(),
      kind: entryKind.optional(),
      flat: z.string(),
      photoUrl: z.string().optional(),
      invitedBy: z.string().optional(),
      validFrom: z.string().optional(),
      validUntil: z.string().optional(),
    })
    .optional(),
});

export const admitParams = societyParams.extend({ passId: z.uuid() });

export const vehicleCheckBody = z.object({ number: z.string().min(1).max(20) });

export const vehicleCheckResponse = z.discriminatedUnion('result', [
  z.object({
    result: z.literal('resident'),
    number: z.string(),
    type: z.enum(['car', 'bike']),
    flat: z.string(),
    owner: z.string(),
  }),
  z.object({
    result: z.literal('visitor'),
    number: z.string(),
    entry: guardVisitorEntrySchema,
  }),
  z.object({ result: z.literal('unknown'), number: z.string() }),
]);

export const flatSearchQuery = z.object({
  search: z.string().trim().max(20).default(''),
});

export const flatSearchResponse = z.object({
  flats: z.array(
    z.object({
      id: z.uuid(),
      label: z.string(),
      block: z.string().optional(),
    }),
  ),
});

// A visitor photo about to be uploaded: its size in bytes (the app sends ~480px JPEGs).
export const photoUploadBody = z.object({
  size: z.number().int().min(1).max(500_000),
});

export const photoUploadResponse = z.object({
  // PUT the JPEG here within 5 minutes, with content-type image/jpeg and exactly `size` bytes.
  uploadUrl: z.string(),
  // Then send this as the new entry's photoKey.
  photoKey: z.string(),
});
