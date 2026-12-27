import { z } from 'zod';
import { clientBody, paged } from '../../lib/schemas.js';

// Dues tab: the pending bills, paying one, past payments. Amounts are always the server's.

export const billSchema = z.object({
  id: z.uuid(),
  status: z.enum(['due', 'overdue', 'paid']),
  period: z.object({ start: z.string(), end: z.string() }),
  amount: z.number().int(),
  dueDate: z.string(),
  daysLeft: z.number().int().optional(),
  lateFeeFrom: z.string(),
  // For 'flat', lateFeePerDay is the one-time fee; lateFeeCap limits a per-day fee (null: none).
  lateFeePerDay: z.number().int(),
  lateFeeType: z.enum(['per_day', 'flat']),
  lateFeeCap: z.number().int().nullable(),
  lateFeeAccrued: z.number().int(),
  // Already received for this bill (cash or part payments); totalDue is what is left.
  paid: z.number().int(),
  totalDue: z.number().int(),
});

// Every unpaid bill of the flat, oldest due date first (empty when nothing is due), and what they
// add up to today (late fees included).
export const pendingBillsResponse = z.object({
  bills: z.array(billSchema),
  totalOutstanding: z.number().int(),
});

// A gateway order to open checkout with (bills and amenity bookings).
export const orderSchema = z.object({
  paymentId: z.uuid(),
  orderId: z.string(),
  gateway: z.string(),
  amount: z.number().int(),
});

export const startPaymentBody = clientBody;

export const paymentSchema = z.object({
  id: z.uuid(),
  // The bill it pays (null for an amenity booking), so the app can find the payment again.
  billId: z.uuid().nullable(),
  // 'reversed': recorded, then taken back by the office (the bill is due again).
  status: z.enum(['pending', 'paid', 'failed', 'reversed']),
  amount: z.number().int(),
  lateFee: z.number().int(),
  method: z.string().nullable(),
  paidAt: z.string().nullable(),
});

export const paymentsPage = paged(
  'payments',
  z.object({
    id: z.uuid(),
    period: z.object({ start: z.string(), end: z.string() }),
    amount: z.number().int(),
    lateFee: z.number().int(),
    paidAt: z.string(),
    // Null when the signed-in user paid.
    paidBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    method: z.string().nullable(),
    // online: in the app; upi_qr: QR + screenshot checked by the office; cash: at the office.
    mode: z.enum(['online', 'upi_qr', 'cash']),
    receiptNo: z.string().nullable(),
  }),
);
