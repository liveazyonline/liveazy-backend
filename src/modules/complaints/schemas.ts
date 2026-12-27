import { z } from 'zod';
import { clientId, paged } from '../../lib/schemas.js';

// Complaints as the resident app shows them (raise, list, detail, messages) and the society
// office's list. A step with no `text` is only a status change; the apps word it in the person's
// language.

export const complaintCategory = z.enum([
  'plumbing',
  'electrical',
  'lift',
  'cleaning',
  'security',
  'parking',
  'noise',
  'other',
]);
export const complaintStatus = z.enum([
  'sent',
  'acknowledged',
  'in_progress',
  'resolved',
]);

export const newComplaintBody = z.object({
  category: complaintCategory,
  area: z.enum(['flat', 'common']),
  title: z.string().trim().min(1).max(80),
  details: z.string().trim().max(500).default(''),
  // From POST /flats/{flatId}/complaint-photos, uploaded before this request.
  photoKey: z.string().max(200).optional(),
  clientId,
});

// A message from the resident, or the line sent when they confirm or reopen.
export const messageBody = z.object({
  text: z.string().trim().min(1).max(300),
});
export const stepBody = z.object({
  text: z.string().trim().max(300).optional(),
});

export const photoUploadBody = z.object({
  size: z.number().int().min(1).max(500_000),
});
export const photoUploadResponse = z.object({
  // PUT the JPEG here within 5 minutes, with content-type image/jpeg and exactly `size` bytes.
  uploadUrl: z.string(),
  // Then send this as the complaint's photoKey.
  photoKey: z.string(),
});

// How long residents can see a proof photo.
export const PROOF_DAYS = 30;

export const complaintSummary = z.object({
  id: z.uuid(),
  category: complaintCategory,
  area: z.enum(['flat', 'common']),
  title: z.string(),
  status: complaintStatus,
  // A resolved complaint the resident has confirmed as fixed: closed for good.
  confirmed: z.boolean(),
  updatedAt: z.string(),
  // The office's latest message, if it said anything.
  latestUpdate: z.string().nullable(),
});

export const complaintDetail = complaintSummary.extend({
  details: z.string(),
  photoUrl: z.string().optional(),
  raisedAt: z.string(),
  timeline: z.array(
    z.object({
      id: z.uuid(),
      from: z.enum(['resident', 'office']),
      text: z.string().nullable(),
      status: complaintStatus.nullable(),
      at: z.string(),
      // The photo added when it was resolved. `url` is gone once it has expired.
      proof: z
        .object({ url: z.string().optional(), expiresAt: z.string() })
        .nullable(),
    }),
  ),
});

export const complaintsPage = paged('complaints', complaintSummary);
