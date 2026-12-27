import type { Database } from '../../db/database.js';
import { AppError } from '../../lib/errors.js';
import type { PaymentGateway } from '../../lib/payments.js';
import { textPdf } from '../../lib/pdf.js';
import { callerIn } from '../households/members.js';
import { billView, lateFeeToday } from './bills.js';
import { receiptLabel } from './ledger.js';
import { sql } from 'kysely';

// Paying maintenance bills: the pending bills, starting a payment, a payment's state and receipt.
// Amounts are always computed here; the app never sends one.

// The flat's payment, if the caller is in that flat (checked alongside the read).
export async function paymentFor(
  db: Database,
  userId: string,
  flatId: string,
  paymentId: string,
) {
  const [, payment] = await Promise.all([
    callerIn(db, userId, flatId),
    db
      .selectFrom('payments')
      .selectAll()
      .where('id', '=', paymentId)
      .where('flatId', '=', flatId)
      .executeTakeFirst(),
  ]);
  if (!payment) {
    throw new AppError('NOT_FOUND');
  }
  return payment;
}

type Payment = Awaited<ReturnType<typeof paymentFor>>;

export function toPayment(payment: Payment) {
  return {
    id: payment.id,
    billId: payment.billId,
    status: payment.status,
    amount: payment.amount,
    lateFee: payment.lateFee,
    method: payment.method,
    paidAt: payment.paidAt?.toISOString() ?? null,
  };
}

// Most unpaid bills one flat can show; three years of unpaid months is already far beyond normal.
const PENDING_LIMIT = 36;

// Every unpaid bill, oldest due date first, with today's late fees, and the total owed. Access is
// checked by the caller.
export async function pendingBills(db: Database, flatId: string) {
  const rows = await db
    .selectFrom('bills as b')
    .selectAll('b')
    .select(received)
    .where('b.flatId', '=', flatId)
    .where('b.paidAt', 'is', null)
    .orderBy('b.dueDate')
    .orderBy('b.id')
    .limit(PENDING_LIMIT)
    .execute();
  const bills = rows.map(row => billView(row, row.received));
  return {
    bills,
    totalOutstanding: bills.reduce((sum, bill) => sum + bill.totalDue, 0),
  };
}

// What a bill has received so far (cash, part payments), as a select on `bills as b`.
const received =
  sql<number>`(SELECT coalesce(sum(a.amount), 0)::int FROM payment_allocations a WHERE a.bill_id = b.id)`.as(
    'received',
  );

export type BillPayment = {
  userId: string;
  flatId: string;
  billId: string;
  clientId: string;
};

// A gateway order for the bill's total today (amount + late fee). A retry with the same clientId,
// or a second person paying the same bill, returns the order already open.
export async function startBillPayment(
  db: Database,
  gateway: PaymentGateway,
  { userId, flatId, billId, clientId }: BillPayment,
) {
  const [caller, bill] = await Promise.all([
    callerIn(db, userId, flatId),
    db
      .selectFrom('bills as b')
      .selectAll('b')
      .select(received)
      .where('b.id', '=', billId)
      .where('b.flatId', '=', flatId)
      .executeTakeFirst(),
  ]);
  if (!bill) {
    throw new AppError('NOT_FOUND');
  }
  const lateFee = lateFeeToday(bill);
  // What is left of it (after cash or part payments).
  const total = bill.amount + lateFee - bill.received;
  const repeat = await db
    .selectFrom('payments')
    .select(['id', 'orderId', 'gateway', 'amount'])
    .where('userId', '=', userId)
    .where('clientId', '=', clientId)
    .where('billId', '=', billId)
    // Online payments always have an order.
    .where('orderId', 'is not', null)
    .$narrowType<{ orderId: string }>()
    .executeTakeFirst();
  if (repeat) {
    return { paymentId: repeat.id, ...repeat };
  }
  if (bill.paidAt || total <= 0) {
    throw new AppError('ALREADY_PAID');
  }
  // Only one payment per bill is open at a time: whoever taps Pay next (same person, or another
  // family member) gets that order back. An order nobody finished, or whose total has since
  // changed (late fee), is closed so a fresh one can be opened.
  const open = await openPayment(db, bill.id);
  if (open) {
    const fresh =
      open.amount === total &&
      Date.now() - open.createdAt.getTime() < OPEN_PAYMENT_MS;
    if (fresh) {
      return { paymentId: open.id, ...open };
    }
    await db
      .updateTable('payments')
      .set({ status: 'failed' })
      .where('id', '=', open.id)
      .where('status', '=', 'pending')
      .execute();
  }
  const order = await gateway.createOrder(total);
  const inserted = await db
    .insertInto('payments')
    .values({
      societyId: caller.societyId,
      flatId: bill.flatId,
      billId: bill.id,
      userId,
      amount: order.amount,
      lateFee,
      gateway: order.gateway,
      orderId: order.orderId,
      clientId,
    })
    // The unique index allows one pending payment per bill: a parallel tap lost the race.
    .onConflict(conflict =>
      conflict
        .column('billId')
        .where('status', '=', 'pending')
        .where('billId', 'is not', null)
        .doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  if (inserted) {
    return { paymentId: inserted.id, ...order };
  }
  const winner = await openPayment(db, bill.id);
  if (!winner) {
    throw new AppError('INTERNAL');
  }
  return { paymentId: winner.id, ...winner };
}

// How long an unfinished payment holds the bill before a new one may replace it.
const OPEN_PAYMENT_MS = 15 * 60 * 1000;

function openPayment(db: Database, billId: string) {
  return (
    db
      .selectFrom('payments')
      .select(['id', 'orderId', 'gateway', 'amount', 'createdAt'])
      .where('billId', '=', billId)
      .where('status', '=', 'pending')
      // Online payments always have an order.
      .where('orderId', 'is not', null)
      .$narrowType<{ orderId: string }>()
      .executeTakeFirst()
  );
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

// A paid maintenance payment's receipt as a one-page PDF: the months it paid, how and when.
export async function receiptPdf(db: Database, payment: Payment) {
  if (payment.status !== 'paid' || !payment.paidAt) {
    throw new AppError('NOT_FOUND');
  }
  const [details, bills] = await Promise.all([
    db
      .selectFrom('flats as f')
      .innerJoin('societies as s', 's.id', 'f.societyId')
      .leftJoin('users as u', join => join.on('u.id', '=', payment.userId))
      .leftJoin('users as r', join =>
        join.on('r.id', '=', payment.recordedByUserId),
      )
      .select([
        'f.label',
        's.name as society',
        'u.name as paidBy',
        'r.name as recordedBy',
      ])
      .where('f.id', '=', payment.flatId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('paymentAllocations as a')
      .innerJoin('bills as b', 'b.id', 'a.billId')
      .select(['b.periodStart', 'b.periodEnd', 'a.amount'])
      .where('a.paymentId', '=', payment.id)
      .orderBy('b.periodStart')
      .execute(),
  ]);
  const how = {
    online: `Online (${payment.method ?? 'gateway'})`,
    upi_qr: 'UPI QR, checked by the society office',
    cash: 'Cash',
  }[payment.mode];
  return textPdf([
    { text: 'LivEazy', size: 20, gap: 30 },
    {
      text: `Payment receipt ${receiptLabel(payment.receiptNo) ?? ''}`,
      size: 14,
      gap: 28,
    },
    { text: `${details.society}, flat ${details.label}` },
    ...bills.map(bill => ({
      text: `Maintenance ${bill.periodStart} to ${bill.periodEnd}: ${rupees(bill.amount)}`,
    })),
    { text: `Total paid: ${rupees(payment.amount)}`, size: 13, gap: 26 },
    {
      text: `Paid on ${payment.paidOn ?? payment.paidAt.toISOString().slice(0, 10)}${details.paidBy ? ` by ${details.paidBy}` : ''}`,
    },
    { text: `How: ${how}` },
    ...(payment.utr ? [{ text: `UPI reference: ${payment.utr}` }] : []),
    ...(payment.gatewayRef
      ? [{ text: `Reference: ${payment.gatewayRef}` }]
      : []),
    ...(details.recordedBy
      ? [
          {
            text: `${payment.mode === 'cash' ? 'Received' : 'Checked'} by ${details.recordedBy}`,
          },
        ]
      : []),
  ]);
}
