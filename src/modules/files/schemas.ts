import { z } from 'zod';

// A signed link to an uploaded photo: /files/<folder>/<uuid>.jpg?exp=…&sig=…
export const fileParams = z.object({
  folder: z.string().regex(/^[a-z-]+$/),
  name: z.string().regex(/^[0-9a-f-]{36}\.jpg$/),
});

export const fileQuery = z.object({ exp: z.string(), sig: z.string() });
