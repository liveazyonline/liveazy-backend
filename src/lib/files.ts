import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Env } from '../config/env.js';
import { hmacHex, sameHex } from './crypto.js';

// Notice images, kept in FILES_DIR until object storage is chosen, and only ever served through
// short-lived signed links (GET /files/<key>?exp&sig), never by guessable paths. Visitor photos
// don't come through here: the guard app uploads them to object storage itself.
const LINK_TTL_SECONDS = 60 * 60;
const KEY = /^[a-z-]+\/[0-9a-f-]{36}\.jpg$/;

export type FileStore = {
  read(key: string): Promise<Buffer | null>;
  url(key: string): string;
  verify(key: string, exp: string, sig: string): boolean;
};

export function createFileStore(env: Env): FileStore {
  const root = path.resolve(env.FILES_DIR);
  const sign = (key: string, exp: string) =>
    hmacHex(env.JWT_SECRET, `file:${key}:${exp}`);
  return {
    async read(key) {
      if (!KEY.test(key)) {
        return null;
      }
      return readFile(path.join(root, key)).catch(() => null);
    },
    url(key) {
      const exp = String(Math.floor(Date.now() / 1000) + LINK_TTL_SECONDS);
      return `${env.PUBLIC_URL}/files/${key}?exp=${exp}&sig=${sign(key, exp)}`;
    },
    verify(key, exp, sig) {
      return (
        /^\d+$/.test(exp) &&
        Number(exp) > Date.now() / 1000 &&
        /^[0-9a-f]{64}$/.test(sig) &&
        sameHex(sign(key, exp), sig)
      );
    },
  };
}
