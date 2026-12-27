import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export function hmacHex(secret: string, value: string) {
  return createHmac('sha256', secret).update(value).digest('hex');
}

// Constant-time comparison of two hex digests of the same algorithm.
export function sameHex(a: string, b: string) {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

// A 6-digit code from a cryptographically secure source ("004213" included).
export function randomOtp() {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}
