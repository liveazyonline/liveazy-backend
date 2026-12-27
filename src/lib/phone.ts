import { z } from 'zod';

// Phone numbers travel as E.164. The apps only send Indian mobiles today (+91 and 10 digits
// starting 6-9); widen this when other countries are supported.
export const indianMobile = z
  .string()
  .trim()
  .regex(/^\+91[6-9]\d{9}$/, { error: 'INVALID_PHONE' });
