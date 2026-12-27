import { z } from 'zod';
import { indianMobile } from '../../lib/phone.js';

// Devices, feedback and emergency contacts.

export const deviceBody = z.object({
  platform: z.enum(['ios', 'android']),
  pushToken: z.string().min(1).max(4096),
  language: z.enum(['en', 'hi', 'gu']),
  appVersion: z.string().min(1).max(40),
});

export const deviceResponse = z.object({ deviceId: z.uuid() });

export const feedbackBody = z.object({
  kind: z.enum(['problem', 'idea', 'thanks']),
  message: z.string().trim().min(1).max(4000),
  appVersion: z.string().max(40).optional(),
  platform: z.string().max(20).optional(),
  osVersion: z.string().max(40).optional(),
  device: z.string().max(80).optional(),
  // Resident app: the flat they are using, so support knows the society.
  flatId: z.uuid().optional(),
});

export const contactSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  phone: z.string(),
});

export const contactsResponse = z.object({ contacts: z.array(contactSchema) });

export const newContactBody = z.object({
  name: z.string().trim().min(1).max(80),
  phone: indianMobile,
});
