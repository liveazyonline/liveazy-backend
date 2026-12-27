import { randomUUID } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import type { Env } from '../config/env.js';

// File storage: a private Cloudflare R2 bucket for every upload (photos, images, documents). The API
// never handles the bytes: it signs a short-lived link for an app to PUT one file (type and size
// fixed) under a fresh random key, stores the key, and gives readers a signed link to view it.
// Modules choose the folder (e.g. `visitors/<societyId>`) and which types they accept.
const UPLOAD_LINK_SECONDS = 5 * 60;
// View links are signed as of the start of the hour and last two, so one file keeps the same URL
// for the whole hour (the apps' image cache keys on the URL) and every link lasts at least an hour.
const VIEW_LINK_SECONDS = 2 * 60 * 60;

// What may be uploaded, with the extension its key gets.
export const fileTypes = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
} as const;

export type FileType = keyof typeof fileTypes;

export type UploadLink = { uploadUrl: string; key: string };

export type Storage = {
  // A one-off link to upload one file of `type` and exactly `size` bytes into `folder`.
  uploadLink(folder: string, type: FileType, size: number): Promise<UploadLink>;
  // A link to view / download the file, valid for at least an hour.
  viewUrl(key: string): Promise<string>;
};

type R2Config = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
};

// The signing time, 'YYYYMMDDTHHMMSSZ', at the start of the current hour.
const startOfHour = () =>
  new Date().toISOString().slice(0, 13).replace(/-/g, '') + '0000Z';

function r2Storage(r2: R2Config): Storage {
  const client = new AwsClient({
    accessKeyId: r2.accessKeyId,
    secretAccessKey: r2.secretAccessKey,
    service: 's3',
    region: 'auto',
  });
  const objectUrl = (key: string, expires: number) => {
    const url = new URL(
      `https://${r2.accountId}.r2.cloudflarestorage.com/${r2.bucket}/${key}`,
    );
    url.searchParams.set('X-Amz-Expires', String(expires));
    return url;
  };
  const viewUrls = new Map<string, string>();
  let cachedHour = '';
  return {
    async uploadLink(folder, type, size) {
      const key = `${folder}/${randomUUID()}.${fileTypes[type]}`;
      // Type and size are part of the signature: R2 refuses any other file.
      const signed = await client.sign(
        new Request(objectUrl(key, UPLOAD_LINK_SECONDS), {
          method: 'PUT',
          headers: { 'content-type': type, 'content-length': String(size) },
        }),
        { aws: { signQuery: true, allHeaders: true } },
      );
      return { uploadUrl: signed.url, key };
    },
    async viewUrl(key) {
      // Lists (the Gate tab polls every 5 s) ask for the same files again and again: links are
      // kept for the hour they are signed in.
      const hour = startOfHour();
      if (hour !== cachedHour) {
        viewUrls.clear();
        cachedHour = hour;
      }
      const cached = viewUrls.get(key);
      if (cached) {
        return cached;
      }
      const signed = await client.sign(
        new Request(objectUrl(key, VIEW_LINK_SECONDS)),
        { aws: { signQuery: true, datetime: hour } },
      );
      viewUrls.set(key, signed.url);
      return signed.url;
    },
  };
}

// Without R2 (development) there is nowhere to upload: the apps' mock APIs keep files on the
// phone, and responses carry no file links.
export function createStorage(env: Env): Storage | null {
  const {
    R2_ACCOUNT_ID: accountId,
    R2_ACCESS_KEY_ID: accessKeyId,
    R2_SECRET_ACCESS_KEY: secretAccessKey,
    R2_BUCKET: bucket,
  } = env;
  // env.ts makes these all-or-nothing.
  return accountId && accessKeyId && secretAccessKey && bucket
    ? r2Storage({ accountId, accessKeyId, secretAccessKey, bucket })
    : null;
}
