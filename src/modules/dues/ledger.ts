import { sql, type Kysely, type Transaction } from 'kysely';
import type { DB } from '../../db/schema.js';
import { today } from '../../lib/time.js';
import { lateFeeOn } from './bills.js';

// What a flat's maintenance payments paid, bill by bill. Payments go to the oldest bill first
// (by due date); an online payment made for one bill goes to that bill first. A bill marked paid
// with nothing allocated to it was settled outside LivEazy and is left alone. A bill is paid when what it received covers its amount plus the late fee as of
// the day of the payment that completed it; that fee is then fixed (`lateFeeCharged`). The split
// is worked out again from all the flat's payments whenever one is added or edited, so editing an
// old cash payment can make a bill unpaid again.

type Db = Kysely<DB> | Transaction<DB>;

// One change to a flat's payments at a time (cash entry, approving a screenshot, an edit, an
// online payment settling), so two people can't both fill the same pending amount.
export async function lockFlat(trx: Transaction<DB>, flatId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`dues:${flatId}`}))`.execute(
    trx,
  );
}

const billColumns = [
  'id',
  'ref',
  'flatId',
  'periodStart',
  'periodEnd',
  'amount',
  'dueDate',
  'lateFeeFrom',
  'lateFeePerDay',
  'lateFeeType',
  'lateFeeCap',
  'lateFeeCharged',
  'paidAt',
] as const;

export async function reallocate(trx: Transaction<DB>, flatId: string) {
  const [bills, payments] = await Promise.all([
    trx
      .selectFrom('bills')
      .select(billColumns)
      .where('flatId', '=', flatId)
      .orderBy('dueDate')
      .orderBy('id')
      .execute(),
    trx
      .selectFrom('payments')
      .select(['id', 'billId', 'amount', 'paidOn', 'paidAt'])
      .where('flatId', '=', flatId)
      .where('status', '=', 'paid')
      .where('bookingId', 'is', null)
      .orderBy('paidOn')
      .orderBy('paidAt')
      .orderBy('id')
      .execute(),
  ]);
  if (bills.length === 0) {
    return;
  }
  const allocated = await trx
    .selectFrom('paymentAllocations')
    .select('billId')
    .distinct()
    .where(
      'billId',
      'in',
      bills.map(b => b.id),
    )
    .execute();
  const hasAllocations = new Set(allocated.map(a => a.billId));
  const outside = new Set(
    bills.filter(b => b.paidAt && !hasAllocations.has(b.id)).map(b => b.id),
  );
  const received = new Map<string, number>();
  const closed = new Map<string, { fee: number; at: Date }>();
  const rows: { paymentId: string; billId: string; amount: number }[] = [];
  for (const payment of payments) {
    let left = payment.amount;
    const day = payment.paidOn ?? today();
    const own = bills.filter(b => b.id === payment.billId);
    for (const bill of [
      ...own,
      ...bills.filter(b => b.id !== payment.billId),
    ]) {
      if (left <= 0) {
        break;
      }
      if (closed.has(bill.id) || outside.has(bill.id)) {
        continue;
      }
      const fee = lateFeeOn(bill, day);
      const got = received.get(bill.id) ?? 0;
      const part = Math.min(left, bill.amount + fee - got);
      if (part > 0) {
        rows.push({ paymentId: payment.id, billId: bill.id, amount: part });
        received.set(bill.id, got + part);
        left -= part;
      }
      if (got + Math.max(part, 0) >= bill.amount + fee) {
        closed.set(bill.id, { fee, at: payment.paidAt ?? new Date() });
      }
    }
  }
  await trx
    .deleteFrom('paymentAllocations')
    .where(
      'billId',
      'in',
      bills.map(b => b.id),
    )
    .execute();
  if (rows.length > 0) {
    await trx.insertInto('paymentAllocations').values(rows).execute();
  }
  // Only bills whose state changed are written.
  for (const bill of bills.filter(b => !outside.has(b.id))) {
    const close = closed.get(bill.id);
    const fee = close?.fee ?? null;
    const paidAt = close?.at ?? null;
    if (
      fee !== bill.lateFeeCharged ||
      (paidAt === null) !== (bill.paidAt === null)
    ) {
      await trx
        .updateTable('bills')
        .set({
          lateFeeCharged: fee,
          paidAt: bill.paidAt && paidAt ? bill.paidAt : paidAt,
        })
        .where('id', '=', bill.id)
        .execute();
    }
  }
}

export type OpenBill = {
  id: string;
  ref: string;
  flatId: string;
  periodStart: string;
  periodEnd: string;
  amount: number;
  dueDate: string;
  lateFeeFrom: string;
  lateFee: number;
  lateFeeCapped: boolean;
  received: number;
  pending: number;
};

// The unpaid bills of these flats with what they received so far and the late fee as of `day`,
// oldest first.
export async function openBills(db: Db, flatIds: string[], day = today()) {
  if (flatIds.length === 0) {
    return [];
  }
  const rows = await db
    .selectFrom('bills as b')
    .select(billColumns.map(c => `b.${c}` as const))
    .select(eb =>
      eb
        .selectFrom('paymentAllocations as a')
        .select(sql<number>`coalesce(sum(a.amount), 0)::int`.as('sum'))
        .whereRef('a.billId', '=', 'b.id')
        .as('received'),
    )
    .where('b.flatId', 'in', flatIds)
    .where('b.paidAt', 'is', null)
    .orderBy('b.dueDate')
    .orderBy('b.id')
    .execute();
  return rows.map((bill): OpenBill => {
    const lateFee = lateFeeOn(bill, day);
    const received = bill.received ?? 0;
    return {
      id: bill.id,
      ref: bill.ref,
      flatId: bill.flatId,
      periodStart: bill.periodStart,
      periodEnd: bill.periodEnd,
      amount: bill.amount,
      dueDate: bill.dueDate,
      lateFeeFrom: bill.lateFeeFrom,
      lateFee,
      lateFeeCapped:
        bill.lateFeeType === 'per_day' &&
        bill.lateFeeCap !== null &&
        lateFee >= bill.lateFeeCap,
      received,
      pending: Math.max(0, bill.amount + lateFee - received),
    };
  });
}

// What one flat still has to pay today.
export async function flatPending(db: Db, flatId: string, day = today()) {
  const bills = await openBills(db, [flatId], day);
  return bills.reduce((sum, bill) => sum + bill.pending, 0);
}

// The society's next receipt number (inside the transaction that records the payment).
export async function nextReceipt(trx: Transaction<DB>, societyId: string) {
  const row = await trx
    .insertInto('societyCounters')
    .values({ societyId, name: 'receipt', last: 1 })
    .onConflict(oc =>
      oc
        .columns(['societyId', 'name'])
        .doUpdateSet({ last: sql<number>`society_counters.last + 1` }),
    )
    .returning('last')
    .executeTakeFirstOrThrow();
  return row.last;
}

export const receiptLabel = (n: number | null) =>
  n === null ? null : `R-${String(n).padStart(4, '0')}`;
