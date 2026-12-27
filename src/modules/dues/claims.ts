import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Kysely, Transaction } from 'kysely';
import type { DB } from '../../db/schema.js';
import type { Storage } from '../../lib/storage.js';
import { receiptLabel } from './ledger.js';

// "I paid by UPI QR": a resident's screenshot and UPI reference number, which the society office
// checks against its bank and approves (a payment and a receipt are made) or marks not found.

type Db = Kysely<DB> | Transaction<DB>;

export const UTR = /^[0-9]{12}$/;

export const rejectReason = z.enum([
  'not_received',
  'amount_differs',
  'unclear',
  'already_used',
  'other',
]);

export const claimSchema = z.object({
  id: z.uuid(),
  // The bill it pays, and that bill's month (its first day); null for older screenshots.
  billId: z.uuid().nullable(),
  billPeriod: z.string().nullable(),
  // The bill's reference, which the resident was asked to put in the payment note.
  billRef: z.string().nullable(),
  // Approved, then taken back by the office (a UPI dispute, a bounced transfer): the bill is due
  // again. The reason, when reversed.
  reversed: z.boolean(),
  reverseReason: z.string().nullable(),
  status: z.enum(['waiting', 'approved', 'rejected']),
  // What the resident says they paid; once approved, `receivedAmount` is what the office found.
  amount: z.number().int(),
  receivedAmount: z.number().int().nullable(),
  paidOn: z.string(),
  utr: z.string(),
  submittedAt: z.string(),
  rejectReason: rejectReason.nullable(),
  rejectNote: z.string().nullable(),
  decidedAt: z.string().nullable(),
  paymentId: z.uuid().nullable(),
  receiptNo: z.string().nullable(),
});

export function selectClaims(db: Db) {
  return db
    .selectFrom('paymentClaims as c')
    .innerJoin('flats as f', 'f.id', 'c.flatId')
    .innerJoin('users as u', 'u.id', 'c.submittedByUserId')
    .leftJoin('users as d', 'd.id', 'c.decidedByUserId')
    .leftJoin('payments as p', 'p.id', 'c.paymentId')
    .leftJoin('bills as b', 'b.id', 'c.billId')
    .select([
      'c.id',
      'c.societyId',
      'c.flatId',
      'c.billId',
      'b.periodStart as billPeriod',
      'b.ref as billRef',
      'p.status as paymentStatus',
      'p.reverseReason',
      'c.screenshotHash',
      'f.label as flat',
      'u.name as submittedBy',
      'u.phone as submittedByPhone',
      'c.amount',
      'c.paidOn',
      'c.utr',
      'c.screenshotKey',
      'c.status',
      'c.rejectReason',
      'c.rejectNote',
      'c.decidedAt',
      'd.name as decidedBy',
      'c.paymentId',
      'c.createdAt',
      'p.amount as receivedAmount',
      'p.receiptNo',
    ]);
}

export type ClaimRow = Awaited<
  ReturnType<ReturnType<typeof selectClaims>['executeTakeFirstOrThrow']>
>;

export const toClaim = (row: ClaimRow): z.infer<typeof claimSchema> => ({
  id: row.id,
  billId: row.billId,
  billPeriod: row.billPeriod,
  billRef: row.billRef,
  reversed: row.paymentStatus === 'reversed',
  reverseReason: row.reverseReason,
  status: row.status,
  amount: row.amount,
  receivedAmount: row.receivedAmount,
  paidOn: row.paidOn,
  utr: row.utr,
  submittedAt: row.createdAt.toISOString(),
  rejectReason: row.rejectReason,
  rejectNote: row.rejectNote,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  paymentId: row.paymentId,
  receiptNo: receiptLabel(row.receiptNo),
});

// The society's QR setup, and whether residents can use it.
export async function paymentSettings(db: Db, societyId: string) {
  const row = await db
    .selectFrom('societyPaymentSettings')
    .selectAll()
    .where('societyId', '=', societyId)
    .executeTakeFirst();
  return {
    row,
    manualReady: !!row?.upiId && !!row.payeeName,
  };
}

export const viewUrl = (storage: Storage | null, key: string | null) =>
  storage && key ? storage.viewUrl(key) : Promise.resolve(null);

// SHA-256 of an uploaded screenshot, to spot the same file sent twice. Reading it also checks it
// was uploaded and is a JPEG (what the app sends): 'missing' / 'not_jpeg' otherwise. null when
// storage isn't set up or can't be reached (the check is then skipped, never blocking a payment).
export async function screenshotFingerprint(
  storage: Storage | null,
  key: string,
): Promise<{ hash: string } | 'missing' | 'not_jpeg' | null> {
  if (!storage) {
    return null;
  }
  try {
    const res = await fetch(await storage.viewUrl(key), {
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 404) {
      return 'missing';
    }
    if (!res.ok) {
      return null;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return 'not_jpeg';
    }
    return { hash: createHash('sha256').update(bytes).digest('hex') };
  } catch {
    return null;
  }
}

export const isUniqueViolation = (error: unknown) =>
  (error as { code?: string } | null)?.code === '23505';
