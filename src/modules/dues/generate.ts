import { sql } from 'kysely';
import type { Database } from '../../db/database.js';
import type { BillingRulesTable } from '../../db/schema.js';
import { addDays, today } from '../../lib/time.js';

// Monthly bills from each society's billing rules. A billing period is a calendar month
// ('YYYY-MM-01'); its bills are made on the bill day, due on the due day (next month when the due
// day comes before the bill day), with the late fee from the day after the grace days.

type Rules = Pick<
  BillingRulesTable,
  | 'societyId'
  | 'maintenanceOwner'
  | 'maintenanceTenant'
  | 'billDay'
  | 'dueDay'
  | 'graceDays'
  | 'lateFeeType'
  | 'lateFeeAmount'
  | 'lateFeeCap'
  | 'startPeriod'
>;

const pad = (n: number) => String(n).padStart(2, '0');

export const periodOf = (day: string) => `${day.slice(0, 7)}-01`;

export function addMonths(period: string, months: number) {
  const date = new Date(`${period}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
}

const dayIn = (period: string, day: number) =>
  `${period.slice(0, 8)}${pad(day)}`;

export const billDate = (period: string, rules: Pick<Rules, 'billDay'>) =>
  dayIn(period, rules.billDay);

// Due date, the last day of grace, and the first day with a late fee, for one period.
export function periodDates(
  period: string,
  rules: Pick<Rules, 'billDay' | 'dueDay' | 'graceDays'>,
) {
  const dueDate = dayIn(
    rules.dueDay >= rules.billDay ? period : addMonths(period, 1),
    rules.dueDay,
  );
  const graceUntil = addDays(dueDate, rules.graceDays);
  return {
    periodEnd: addDays(addMonths(period, 1), -1),
    dueDate,
    graceUntil,
    lateFeeFrom: addDays(graceUntil, 1),
  };
}

// The first month billed when rules are saved for the first time on `day`: this month if its bill
// day hasn't passed, otherwise next month (no surprise bills for a month already under way).
export const firstPeriod = (day: string, rules: Pick<Rules, 'billDay'>) =>
  day <= billDate(periodOf(day), rules)
    ? periodOf(day)
    : addMonths(periodOf(day), 1);

// The month whose bills are next made: the one after the newest billed month, never before the
// first month.
export function nextPeriod(
  latest: string | null,
  rules: Pick<Rules, 'startPeriod'>,
) {
  const next = latest ? addMonths(latest, 1) : rules.startPeriod;
  return next > rules.startPeriod ? next : rules.startPeriod;
}

// Makes this month's bills for one society if its bill day has come. Every flat gets one: the
// tenant amount when the flat is let out (an active tenant), otherwise the owner amount. Safe to
// run again: a flat already billed for the month is skipped. Returns the bills made.
export async function generateFor(db: Database, rules: Rules, day = today()) {
  const period = periodOf(day);
  if (period < rules.startPeriod || day < billDate(period, rules)) {
    return 0;
  }
  const { periodEnd, dueDate, lateFeeFrom } = periodDates(period, rules);
  const result = await sql`
    INSERT INTO bills (society_id, flat_id, period_start, period_end, amount, due_date,
      late_fee_from, late_fee_per_day, late_fee_type, late_fee_cap)
    SELECT f.society_id, f.id, ${period}::date, ${periodEnd}::date,
      CASE WHEN EXISTS (
        SELECT 1 FROM memberships m
        WHERE m.flat_id = f.id AND m.role = 'tenant' AND m.status = 'active'
      ) THEN ${rules.maintenanceTenant}::int ELSE ${rules.maintenanceOwner}::int END,
      ${dueDate}::date, ${lateFeeFrom}::date, ${rules.lateFeeAmount}::int,
      ${rules.lateFeeType}, ${rules.lateFeeType === 'per_day' ? rules.lateFeeCap : null}::int
    FROM flats f
    WHERE f.society_id = ${rules.societyId}
    ON CONFLICT (flat_id, period_start) DO NOTHING
  `.execute(db);
  return Number(result.numAffectedRows ?? 0);
}

// Every society with billing rules. One society failing doesn't stop the others.
export async function generateAll(db: Database, day = today()) {
  const all = await db.selectFrom('billingRules').selectAll().execute();
  const results: { societyId: string; made: number; error?: string }[] = [];
  for (const rules of all) {
    try {
      results.push({
        societyId: rules.societyId,
        made: await generateFor(db, rules, day),
      });
    } catch (error) {
      results.push({
        societyId: rules.societyId,
        made: 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}
