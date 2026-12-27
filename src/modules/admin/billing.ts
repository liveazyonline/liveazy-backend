import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sql } from 'kysely';
import { adminAt } from '../../lib/access.js';
import { societyParams } from '../../lib/schemas.js';
import { addDays, today } from '../../lib/time.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';
import { lateFeeToday } from '../dues/bills.js';
import {
  billDate,
  firstPeriod,
  nextPeriod,
  periodOf,
} from '../dues/generate.js';

// Billing rules (what a month's maintenance is, when it is due, the late fee) and the current
// billing month at a glance. Bills themselves are made by `pnpm bills:generate`.

const rupees = (max: number) => z.number().int().min(1).max(max);

const rulesSchema = z.object({
  // Owner: the flat isn't let out; tenant: it is. `shop` is kept but not billed until flats have
  // a kind.
  maintenance: z.object({
    owner: rupees(1_000_000),
    tenant: rupees(1_000_000),
    shop: rupees(1_000_000).nullable(),
  }),
  billDay: z.number().int().min(1).max(28),
  dueDay: z.number().int().min(1).max(28),
  graceDays: z.number().int().min(0).max(60),
  // per_day: `amount` for each day after grace, up to `cap` (null: no cap). flat: `amount` once.
  // An amount of 0 means no late fee.
  lateFee: z.object({
    type: z.enum(['per_day', 'flat']),
    amount: z.number().int().min(0).max(100_000),
    cap: rupees(1_000_000).nullable(),
  }),
});

const rulesBody = rulesSchema.refine(
  r =>
    r.lateFee.cap === null ||
    (r.lateFee.type === 'per_day' && r.lateFee.cap >= r.lateFee.amount),
  { path: ['lateFee', 'cap'], message: 'cap' },
);

const cycleSchema = z.object({
  // The newest month that has bills (null before the first bills).
  periodStart: z.string().nullable(),
  // When the next month's bills are made (null until rules are set).
  nextBillingDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  // The last day without a late fee.
  graceUntil: z.string().nullable(),
  billed: z.number().int(),
  collected: z.number().int(),
  pending: z.number().int(),
  pendingFlats: z.number().int(),
  lateFeesAccrued: z.number().int(),
});

export const billingRoutes: FastifyPluginAsyncZod = app => {
  const { db } = app;

  const readRules = (societyId: string) =>
    db
      .selectFrom('billingRules')
      .selectAll()
      .where('societyId', '=', societyId)
      .executeTakeFirst();

  type RulesRow = NonNullable<Awaited<ReturnType<typeof readRules>>>;
  const toRules = (r: RulesRow): z.infer<typeof rulesSchema> => ({
    maintenance: {
      owner: r.maintenanceOwner,
      tenant: r.maintenanceTenant,
      shop: r.maintenanceShop,
    },
    billDay: r.billDay,
    dueDay: r.dueDay,
    graceDays: r.graceDays,
    lateFee: {
      type: r.lateFeeType,
      amount: r.lateFeeAmount,
      cap: r.lateFeeCap,
    },
  });

  // null until the society's rules are set for the first time.
  app.get(
    '/societies/:societyId/billing/rules',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        response: { 200: rulesSchema.nullable() },
      },
    },
    async req => {
      const { societyId } = req.params;
      const [, rules] = await Promise.all([
        adminAt(db, adminOf(req).id, societyId),
        readRules(societyId),
      ]);
      return rules ? toRules(rules) : null;
    },
  );

  // Saves the full rules. Only bills made from now on use them. The first save also fixes the
  // first month billed.
  app.put(
    '/societies/:societyId/billing/rules',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        body: rulesBody,
        response: { 200: rulesSchema },
      },
    },
    async req => {
      const { societyId } = req.params;
      const userId = adminOf(req).id;
      await adminAt(db, userId, societyId);
      const { maintenance, lateFee, billDay, dueDay, graceDays } = req.body;
      const values = {
        maintenanceOwner: maintenance.owner,
        maintenanceTenant: maintenance.tenant,
        maintenanceShop: maintenance.shop,
        billDay,
        dueDay,
        graceDays,
        lateFeeType: lateFee.type,
        lateFeeAmount: lateFee.amount,
        lateFeeCap: lateFee.type === 'per_day' ? lateFee.cap : null,
        updatedByUserId: userId,
      };
      const saved = await db
        .insertInto('billingRules')
        .values({
          ...values,
          societyId,
          startPeriod: firstPeriod(today(), { billDay }),
        })
        .onConflict(oc => oc.column('societyId').doUpdateSet(values))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRules(saved);
    },
  );

  // The newest billed month: what was billed, collected and is still pending (late fees as of
  // today), and when the next bills are made.
  app.get(
    '/societies/:societyId/billing/cycles/current',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        response: { 200: cycleSchema },
      },
    },
    async req => {
      const { societyId } = req.params;
      const day = today();
      const [, rules, latest] = await Promise.all([
        adminAt(db, adminOf(req).id, societyId),
        readRules(societyId),
        db
          .selectFrom('bills')
          .select(sql<string | null>`max(period_start)`.as('period'))
          .where('societyId', '=', societyId)
          .where('periodStart', '<=', periodOf(day))
          .executeTakeFirstOrThrow(),
      ]);
      const period = latest.period;
      const bills = period
        ? await db
            .selectFrom('bills as b')
            .selectAll('b')
            .select(eb =>
              eb
                .selectFrom('paymentAllocations as a')
                .select(sql<number>`coalesce(sum(a.amount), 0)::int`.as('sum'))
                .whereRef('a.billId', '=', 'b.id')
                .as('received'),
            )
            .where('b.societyId', '=', societyId)
            .where('b.periodStart', '=', period)
            .execute()
        : [];
      let billed = 0;
      let collected = 0;
      let pending = 0;
      let pendingFlats = 0;
      let lateFeesAccrued = 0;
      // Collected counts part payments too; a paid bill's late fee is the one it was paid with.
      for (const bill of bills) {
        const received = bill.received ?? 0;
        billed += bill.amount;
        collected += received;
        if (bill.paidAt) {
          lateFeesAccrued += bill.lateFeeCharged ?? 0;
        } else {
          const fee = lateFeeToday(bill);
          pending += Math.max(0, bill.amount + fee - received);
          pendingFlats += 1;
          lateFeesAccrued += fee;
        }
      }
      const first = bills[0];
      return {
        periodStart: period,
        nextBillingDate: rules
          ? billDate(nextPeriod(period, rules), rules)
          : null,
        dueDate: first?.dueDate ?? null,
        graceUntil: first ? addDays(first.lateFeeFrom, -1) : null,
        billed,
        collected,
        pending,
        pendingFlats,
        lateFeesAccrued,
      };
    },
  );

  return Promise.resolve();
};
