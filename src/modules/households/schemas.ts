import { z } from 'zod';
import { indianMobile } from '../../lib/phone.js';

export const memberParams = z.object({ flatId: z.uuid(), memberId: z.uuid() });

export const addMemberBody = z.object({
  name: z.string().trim().min(2).max(80),
  phone: indianMobile,
  // Family joins the caller's household; a tenant starts the tenant household.
  role: z.enum(['resident', 'tenant']),
});

export const member = z.object({
  id: z.uuid(),
  name: z.string(),
  phone: z.string(),
  role: z.enum(['owner', 'tenant', 'resident']),
  household: z.enum(['owner', 'tenant']),
  status: z.enum(['active', 'invited']),
  isYou: z.boolean(),
  // Invites only: when it stops working (ISO 8601).
  inviteExpiresAt: z.string().nullable(),
});

export const membersResponse = z.object({ members: z.array(member) });
