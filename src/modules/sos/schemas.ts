import { z } from 'zod';
import { clientId } from '../../lib/schemas.js';

// An SOS as the resident app shows it ("Security is on the way"), and the guard app's alarm list.

export const sosKind = z.enum(['medical', 'fire', 'intruder', 'other']);

export const sosSchema = z.object({
  id: z.uuid(),
  kind: sosKind.nullable(),
  flat: z.string(),
  raisedAt: z.string(),
  acknowledgedBy: z.object({ name: z.string() }).nullable(),
  acknowledgedAt: z.string().nullable(),
  status: z.enum(['active', 'acknowledged', 'cancelled', 'resolved']),
});

export const raiseSosBody = z.object({ kind: sosKind.optional(), clientId });

export const societyResponse = z.object({
  id: z.uuid(),
  name: z.string(),
  address: z.string().nullable(),
  security: z.array(z.object({ name: z.string(), phone: z.string() })),
});

// Guard app.
export const activeSosQuery = z.object({
  status: z.literal('active').default('active'),
});

export const activeSosResponse = z.object({
  sos: z.array(
    z.object({
      id: z.uuid(),
      flat: z.string(),
      kind: z.string().nullable(),
      raisedAt: z.string(),
      raisedBy: z.object({ name: z.string() }),
      acknowledgedBy: z.object({ name: z.string() }).nullable(),
    }),
  ),
});
