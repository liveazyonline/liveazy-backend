import { createHmac, randomBytes } from 'node:crypto';

// TOTP (RFC 6238) for resident passes: SHA-1, 8 digits, 30-second steps. The app computes codes
// offline from the secret; the server checks the current step ± 1 (clock drift).
export const TOTP = { period: 30, digits: 8, algorithm: 'SHA1' } as const;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newSecret() {
  const bytes = randomBytes(20);
  let bits = '';
  for (const byte of bytes) {
    bits += byte.toString(2).padStart(8, '0');
  }
  return (bits.match(/.{5}/g) ?? [])
    .map(chunk => ALPHABET[parseInt(chunk, 2)])
    .join('');
}

function decode(secret: string) {
  const bits = Array.from(secret, char => char)
    .map(char => ALPHABET.indexOf(char).toString(2).padStart(5, '0'))
    .join('');
  return Buffer.from(
    (bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2)),
  );
}

export function codeAt(secret: string, counter: number) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hash = createHmac('sha1', decode(secret)).update(message).digest();
  const offset = (hash.at(-1) ?? 0) & 0x0f;
  const value = hash.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 10 ** TOTP.digits).padStart(TOTP.digits, '0');
}

// The step the code belongs to (now ± 1), or null.
export function matchingCounter(secret: string, code: string) {
  const now = Math.floor(Date.now() / 1000 / TOTP.period);
  return [now, now - 1, now + 1].find(c => codeAt(secret, c) === code) ?? null;
}
