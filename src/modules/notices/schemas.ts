import { z } from 'zod';
import { paged } from '../../lib/schemas.js';

// Notices tab: the society's notices, for the flat's block.

export const noticeSchema = z.object({
  id: z.uuid(),
  // important notices are listed first.
  priority: z.enum(['normal', 'important']),
  title: z.string(),
  body: z.string(),
  postedAt: z.string(),
  // After this the notice is gone from the feed.
  expireAt: z.string(),
  // Unread = not opened and posted in the last 7 days; older ones show as read.
  read: z.boolean(),
  images: z.array(
    z.object({ id: z.uuid(), thumbUrl: z.string(), url: z.string() }),
  ),
});

export const noticesPage = paged('notices', noticeSchema);

export const unreadCountResponse = z.object({ count: z.number().int() });

// The feed's cursor sort value: "<priority>|<postedAt>".
export const noticesCursorAt = z
  .string()
  .regex(/^(normal|important)\|/)
  .refine(
    value =>
      z.iso.datetime().safeParse(value.slice(value.indexOf('|') + 1)).success,
  );
