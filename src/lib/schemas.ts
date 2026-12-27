import { z } from 'zod';

// Request and response pieces many modules share. Each module keeps its own shapes in its
// schemas.ts; routes never declare a schema inline.

export const idParams = z.object({ id: z.uuid() });
export const flatParams = z.object({ flatId: z.uuid() });
export const societyParams = z.object({ societyId: z.uuid() });
// One item of a flat / society: the path names its flat or society, so the access check and the
// read run together and the read is limited to that flat (`… AND flat_id = $flatId`).
export const flatItemParams = flatParams.extend({ id: z.uuid() });
export const societyItemParams = societyParams.extend({ id: z.uuid() });

// Sent with every create the app may retry: a repeat returns the first result.
export const clientId = z.string().min(1).max(64);
export const clientBody = z.object({ clientId });

// A calendar day, 'YYYY-MM-DD'.
export const day = z.iso.date();

export const pageQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// A page of a list: { <key>: [...], nextCursor }.
export function paged<K extends string, T extends z.ZodType>(key: K, item: T) {
  return z.object({
    [key]: z.array(item),
    nextCursor: z.string().nullable(),
  } as Record<K, z.ZodArray<T>> & { nextCursor: z.ZodNullable<z.ZodString> });
}

// Gateway checkout results and webhooks: their shape is the gateway's, checked by its signature.
export const gatewayBody = z.looseObject({});
