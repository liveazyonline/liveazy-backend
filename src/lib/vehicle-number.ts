import { z } from 'zod';

// Indian plates, compact and upper case ("GJ01AB1234", Bharat series "22BH1234AA"), the same rules
// as the apps' vehicle-number.ts.
const STANDARD = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/;
const BHARAT = /^\d{2}BH\d{4}[A-Z]{1,2}$/;

export function compactPlate(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidPlate(compact: string) {
  return STANDARD.test(compact) || BHARAT.test(compact);
}

// Accepts any spacing; gives the compact form. Not a plate: 'INVALID_NUMBER'.
export const plate = z
  .string()
  .max(20)
  .transform(compactPlate)
  .refine(isValidPlate, { error: 'INVALID_NUMBER' });
