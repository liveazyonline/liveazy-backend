import { z } from 'zod';
import { indianMobile } from '../../lib/phone.js';

// Request and response shapes of the auth endpoints. Responses are serialised through these, so
// fields not listed here never leave the server.

// The app signing in. Sent only to the sign-in endpoints; after that it travels in the tokens.
const app = z.enum(['resident', 'guard', 'admin']);

export const otpRequestBody = z.object({
  phone: indianMobile,
  channel: z.enum(['whatsapp', 'sms']).default('whatsapp'),
  app,
});

export const verifyBody = z.object({
  phone: indianMobile,
  otp: z.string().regex(/^\d{6}$/),
  app,
  // Resident app only, when signing up: creates the account.
  signUp: z.object({ name: z.string().trim().min(2).max(80) }).optional(),
});

export const updateProfileBody = z.object({
  name: z.string().trim().min(2).max(80),
});

export const refreshBody = z.object({
  refreshToken: z.string().min(1).max(2000),
});

// Sign-in's first step: a registered number has just been sent a code (OTP screen next); a new
// number goes to sign-up (name), which requests the code itself. The guard app has no sign-up: a
// number that isn't a guard is NOT_A_GUARD (404).
export const loginResponse = z.discriminatedUnion('nextStep', [
  z.object({
    nextStep: z.literal('OTP_CHALLENGE'),
    registered: z.literal(true),
    resendAfterSeconds: z.number().int(),
  }),
  z.object({
    nextStep: z.literal('REGISTRATION'),
    registered: z.literal(false),
  }),
]);

export const accessTokenResponse = z.object({ accessToken: z.string() });

export const otpRequestResponse = z.object({
  resendAfterSeconds: z.number().int(),
});

export const residentUser = z.object({
  id: z.uuid(),
  name: z.string(),
  phone: z.string(),
  flats: z.array(
    z.object({
      id: z.uuid(),
      flat: z.string(),
      // For the society's own routes (updates, amenities…) while this flat is active.
      societyId: z.uuid(),
      society: z.string(),
      role: z.enum(['owner', 'tenant', 'resident']),
    }),
  ),
  // Invites to answer (POST /invites/{id}/accept or /decline); nothing of these flats is visible
  // before accepting.
  invites: z.array(
    z.object({
      id: z.uuid(),
      flat: z.string(),
      society: z.string(),
      role: z.enum(['owner', 'tenant', 'resident']),
      invitedBy: z.string().optional(),
    }),
  ),
});

export const guardUser = z.object({
  id: z.uuid(),
  name: z.string(),
  phone: z.string(),
  // The societies the guard is assigned to now.
  societies: z.array(z.object({ societyId: z.uuid(), society: z.string() })),
});

// The society admin (web dashboard): the one society they run.
export const adminUser = z.object({
  id: z.uuid(),
  name: z.string(),
  phone: z.string(),
  society: z.object({ id: z.uuid(), name: z.string() }),
});

// GET / PATCH /me: the signed-in app's profile.
export const meResponse = z.union([residentUser, guardUser, adminUser]);

export const signInResponse = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  user: meResponse,
});

// Error bodies, for documentation of the shape (the error handler builds them).
export const errorBody = z.looseObject({
  code: z.string(),
  message: z.string(),
});
