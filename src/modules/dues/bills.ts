import { daysBetween, today } from '../../lib/time.js';

// A bill as of today: status and late fee are computed, never stored.
type BillRow = {
  id: string;
  periodStart: string;
  periodEnd: string;
  amount: number;
  dueDate: string;
  lateFeeFrom: string;
  lateFeePerDay: number;
  lateFeeType: 'per_day' | 'flat';
  lateFeeCap: number | null;
  paidAt: Date | null;
};

// Per day: the daily fee for each day from lateFeeFrom, up to the cap. Flat: the fee once, from
// lateFeeFrom.
export function lateFeeOn(
  bill: Pick<
    BillRow,
    'lateFeeFrom' | 'lateFeePerDay' | 'lateFeeType' | 'lateFeeCap'
  >,
  day: string,
) {
  if (day < bill.lateFeeFrom) {
    return 0;
  }
  if (bill.lateFeeType === 'flat') {
    return bill.lateFeePerDay;
  }
  const fee = (daysBetween(bill.lateFeeFrom, day) + 1) * bill.lateFeePerDay;
  return bill.lateFeeCap === null ? fee : Math.min(fee, bill.lateFeeCap);
}

export function lateFeeToday(bill: BillRow) {
  return lateFeeOn(bill, today());
}

// `received`: what the bill got so far from part payments; totalDue is what is left.
export function billView(bill: BillRow, received = 0) {
  const lateFeeAccrued = lateFeeToday(bill);
  return {
    id: bill.id,
    status: bill.paidAt
      ? ('paid' as const)
      : today() > bill.dueDate
        ? ('overdue' as const)
        : ('due' as const),
    period: { start: bill.periodStart, end: bill.periodEnd },
    amount: bill.amount,
    dueDate: bill.dueDate,
    // Days until the due date in India time (0 on the day, negative once overdue); not for paid
    // bills.
    daysLeft: bill.paidAt ? undefined : daysBetween(today(), bill.dueDate),
    lateFeeFrom: bill.lateFeeFrom,
    lateFeePerDay: bill.lateFeePerDay,
    lateFeeType: bill.lateFeeType,
    lateFeeCap: bill.lateFeeCap,
    lateFeeAccrued,
    paid: received,
    totalDue: bill.paidAt
      ? 0
      : Math.max(0, bill.amount + lateFeeAccrued - received),
  };
}
