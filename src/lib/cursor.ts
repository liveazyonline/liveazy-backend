import { z } from 'zod';
import { AppError } from './errors.js';

// Cursor pagination: lists are ordered by a sort value then id (both descending), and the cursor
// is the last row's pair, opaque to the apps (base64url JSON). The sort value is checked against
// its format, so a tampered cursor is a 400, never a failing query.
export type Cursor = { at: string; id: string };

export function encodeCursor(at: string, id: string) {
  return Buffer.from(JSON.stringify({ at, id })).toString('base64url');
}

// Formats of the sort value: a timestamp (toISOString) or a day ('YYYY-MM-DD').
export const cursorAt = { time: z.iso.datetime(), day: z.iso.date() };

export function decodeCursor(
  cursor: string | undefined,
  at: z.ZodType<string> = cursorAt.time,
): Cursor | null {
  if (!cursor) {
    return null;
  }
  try {
    return z
      .object({ at, id: z.uuid() })
      .parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new AppError('VALIDATION_FAILED', { fields: ['cursor'] });
  }
}

// Fetch limit + 1 rows; this trims the extra one and gives the next cursor.
export function page<T extends { id: string }>(
  rows: T[],
  limit: number,
  sortValue: (row: T) => string,
) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > limit && last
        ? encodeCursor(sortValue(last), last.id)
        : null,
  };
}
