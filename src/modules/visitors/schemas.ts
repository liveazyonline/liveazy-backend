import { z } from 'zod';
import { indianMobile } from '../../lib/phone.js';
import { clientBody, day, pageQuery, paged } from '../../lib/schemas.js';
import { entryKind, entrySchema, passSchema } from '../gate/schemas.js';

// Resident app, Visitors tab.

// An entry as the resident app shows it: whether the signed-in user answered it ("You") or
// someone else did (decidedBy has their name).
export const residentEntrySchema = entrySchema.extend({
  decidedByMe: z.boolean(),
});
export const residentEntriesPage = paged('entries', residentEntrySchema);

export const visitorRequestsResponse = z.object({
  requests: z.array(
    entrySchema.pick({
      id: true,
      name: true,
      kind: true,
      vehicle: true,
      photoUrl: true,
      arrivedAt: true,
    }),
  ),
});

export const decisionBody = z.object({
  decision: z.enum(['approve', 'deny']),
  clientId: z.string().max(64).optional(),
});

export const passesPage = paged('passes', passSchema);

// "current": not used and not over yet (soonest first); "past": used or over (latest first).
export const passesQuery = pageQuery.extend({
  status: z.enum(['current', 'past']),
});

// Minutes of the day: from 0 (00:00) to 1440 (midnight at the end).
export const newPassBody = clientBody
  .extend({
    name: z.string().trim().min(2).max(80),
    phone: indianMobile.optional(),
    kind: entryKind,
    startDay: day,
    endDay: day,
    from: z.number().int().min(0).max(1439),
    to: z.number().int().min(1).max(1440),
  })
  .refine(pass => pass.to > pass.from, { path: ['to'] });
