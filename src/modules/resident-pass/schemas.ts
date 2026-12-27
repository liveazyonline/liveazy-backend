import { z } from 'zod';

// The seed of the rotating resident QR (TOTP parameters included).
export const residentPassResponse = z.object({
  residentId: z.string(),
  secret: z.string(),
  period: z.number(),
  digits: z.number(),
  algorithm: z.string(),
  // The server's clock (seconds): the app corrects its own by the difference, so a phone with the
  // wrong time still makes valid codes.
  serverTime: z.number().int(),
});
