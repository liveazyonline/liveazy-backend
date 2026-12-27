import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminAt } from '../../lib/access.js';
import { addDays, istTimestamp, today } from '../../lib/time.js';
import { societyParams } from '../../lib/schemas.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';
import { selectSos, sosAlert, toAlert } from './sos.js';
import {
  selectRequests,
  structureRequest,
  toRequest,
} from './structure-requests.js';

// The Overview page: the numbers on its cards (summary) and the list of what the committee should
// know about (notifications). Both are read from what the apps already store, nothing is saved.

const summary = z.object({
  collection: z.object({
    // First day of the newest billing period that has started; null when nothing was billed yet.
    periodStart: z.string().nullable(),
    collected: z.number().int(),
    billed: z.number().int(),
    paidFlats: z.number().int(),
    totalFlats: z.number().int(),
  }),
  pendingDues: z.object({
    amount: z.number().int(),
    flats: z.number().int(),
    overdueWithLateFee: z.number().int(),
  }),
  gateToday: z.object({
    entries: z.number().int(),
    byQrPass: z.number().int(),
    ownerApproved: z.number().int(),
    denied: z.number().int(),
  }),
  complaints: z.object({
    open: z.number().int(),
    pastTarget: z.number().int(),
  }),
  activeSos: sosAlert.nullable(),
  // Residents' payment screenshots waiting to be checked.
  paymentChecks: z.object({ waiting: z.number().int() }),
});

const base = {
  id: z.string(),
  at: z.string(),
  // Someone on the committee needs to act.
  needsAction: z.boolean(),
  // The dashboard page that opens the related screen.
  link: z.string(),
};
const notification = z.discriminatedUnion('kind', [
  z.object({
    ...base,
    kind: z.literal('sos'),
    flat: z.string(),
    guard: z.string(),
    ackSeconds: z.number().int(),
  }),
  z.object({
    ...base,
    kind: z.literal('booking'),
    flat: z.string(),
    amenity: z.string(),
    startDay: z.string(),
    endDay: z.string(),
  }),
  z.object({
    ...base,
    kind: z.literal('complaint'),
    flat: z.string(),
    title: z.string(),
    late: z.boolean(),
    raisedAt: z.string(),
  }),
  z.object({ ...base, kind: z.literal('dues'), count: z.number().int() }),
  z.object({
    ...base,
    kind: z.literal('payment'),
    flat: z.string(),
    amount: z.number().int(),
    mode: z.enum(['online', 'upi_qr', 'cash']),
    resident: z.string(),
    channel: z.string().nullable(),
    // Cash: who entered it; QR: who checked it.
    recordedBy: z.string().nullable(),
  }),
  // Screenshots waiting to be checked (one item with the count and the oldest one's time).
  z.object({
    ...base,
    kind: z.literal('payment_check'),
    count: z.number().int(),
  }),
  z.object({ ...base, kind: z.literal('request'), request: structureRequest }),
]);

// How many notifications are sent, and how far back the quiet ones (no action needed) go.
const MAX_NOTIFICATIONS = 30;
const RECENT_DAYS = 7;
const REQUEST_DAYS = 14;
const PAYMENTS_SHOWN = 4;

export const overviewRoutes: FastifyPluginAsyncZod = app => {
  const { db } = app;

  app.get(
    '/societies/:societyId/dashboard/summary',
    {
      onRequest: requireAdmin,
      schema: { params: societyParams, response: { 200: summary } },
    },
    async request => {
      const { societyId } = request.params;
      const day = today();
      const [, period, flats, pending, gate, complaints, sos, checks] =
        await Promise.all([
          adminAt(db, adminOf(request).id, societyId),
          // The newest period that has started, with how much of it was paid.
          db
            .selectFrom('bills')
            .select([
              sql<string | null>`max(period_start)`.as('periodStart'),
              sql<string>`coalesce(sum(amount), 0)`.as('billed'),
              sql<string>`coalesce(sum(amount) FILTER (WHERE paid_at IS NOT NULL), 0)`.as(
                'collected',
              ),
              sql<string>`count(*) FILTER (WHERE paid_at IS NOT NULL)`.as(
                'paidFlats',
              ),
            ])
            .where('societyId', '=', societyId)
            .where(
              'periodStart',
              '=',
              db
                .selectFrom('bills')
                .select(sql<string>`max(period_start)`.as('latest'))
                .where('societyId', '=', societyId)
                .where('periodStart', '<=', day),
            )
            .executeTakeFirstOrThrow(),
          db
            .selectFrom('flats')
            .select(eb => eb.fn.countAll<string>().as('count'))
            .where('societyId', '=', societyId)
            .executeTakeFirstOrThrow(),
          // Not paid and past the due date.
          db
            .selectFrom('bills')
            .select([
              sql<string>`coalesce(sum(amount), 0)`.as('amount'),
              sql<string>`count(DISTINCT flat_id)`.as('flats'),
              sql<string>`count(*) FILTER (WHERE late_fee_per_day > 0 AND late_fee_from < ${day})`.as(
                'withLateFee',
              ),
            ])
            .where('societyId', '=', societyId)
            .where('paidAt', 'is', null)
            .where('dueDate', '<', day)
            .executeTakeFirstOrThrow(),
          // Today's visitors the gate decided on (the same rules as the visitors list).
          db
            .selectFrom('gateEntries')
            .select([
              sql<string>`count(*)`.as('entries'),
              sql<string>`count(*) FILTER (WHERE status = 'approved' AND pass_id IS NOT NULL)`.as(
                'byQrPass',
              ),
              sql<string>`count(*) FILTER (WHERE status = 'approved' AND pass_id IS NULL)`.as(
                'ownerApproved',
              ),
              sql<string>`count(*) FILTER (WHERE status = 'denied')`.as(
                'denied',
              ),
            ])
            .where('societyId', '=', societyId)
            .where('type', '=', 'visitor')
            .where('status', 'in', ['approved', 'denied'])
            .where('arrivedAt', '>=', new Date(istTimestamp(day, 0)))
            .where('arrivedAt', '<', new Date(istTimestamp(addDays(day, 1), 0)))
            .executeTakeFirstOrThrow(),
          db
            .selectFrom('complaints')
            .select([
              sql<string>`count(*)`.as('open'),
              sql<string>`count(*) FILTER (WHERE created_at < now() - interval '3 days')`.as(
                'pastTarget',
              ),
            ])
            .where('societyId', '=', societyId)
            .where('status', '=', 'sent')
            .executeTakeFirstOrThrow(),
          selectSos(db)
            .where('s.societyId', '=', societyId)
            .where('s.cancelledAt', 'is', null)
            .where('s.resolvedAt', 'is', null)
            .orderBy('s.raisedAt', 'desc')
            .limit(1)
            .executeTakeFirst(),
          db
            .selectFrom('paymentClaims')
            .select(eb => eb.fn.countAll<string>().as('count'))
            .where('societyId', '=', societyId)
            .where('status', '=', 'waiting')
            .executeTakeFirstOrThrow(),
        ]);
      return {
        collection: {
          periodStart: period.periodStart,
          collected: Number(period.collected),
          billed: Number(period.billed),
          paidFlats: Number(period.paidFlats),
          totalFlats: Number(flats.count),
        },
        pendingDues: {
          amount: Number(pending.amount),
          flats: Number(pending.flats),
          overdueWithLateFee: Number(pending.withLateFee),
        },
        gateToday: {
          entries: Number(gate.entries),
          byQrPass: Number(gate.byQrPass),
          ownerApproved: Number(gate.ownerApproved),
          denied: Number(gate.denied),
        },
        complaints: {
          open: Number(complaints.open),
          pastTarget: Number(complaints.pastTarget),
        },
        activeSos: sos ? toAlert(sos) : null,
        paymentChecks: { waiting: Number(checks.count) },
      };
    },
  );

  // Built when asked: what needs the committee first, then the latest news.
  app.get(
    '/societies/:societyId/notifications',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        response: { 200: z.object({ notifications: z.array(notification) }) },
      },
    },
    async request => {
      const { societyId } = request.params;
      const day = today();
      const recent = new Date(Date.now() - RECENT_DAYS * 86_400_000);
      const requestSince = new Date(Date.now() - REQUEST_DAYS * 86_400_000);
      const [, sos, complaints, overdue, bookings, payments, requests, checks] =
        await Promise.all([
          adminAt(db, adminOf(request).id, societyId),
          selectSos(db)
            .where('s.societyId', '=', societyId)
            .where('s.cancelledAt', 'is', null)
            .where('s.resolvedAt', 'is', null)
            .orderBy('s.raisedAt', 'desc')
            .limit(5)
            .execute(),
          db
            .selectFrom('complaints as c')
            .innerJoin('flats as f', 'f.id', 'c.flatId')
            .select([
              'c.id',
              'c.title',
              'c.createdAt',
              'f.label as flat',
              sql<boolean>`c.created_at < now() - interval '3 days'`.as('late'),
            ])
            .where('c.societyId', '=', societyId)
            .where('c.status', '=', 'sent')
            .orderBy('c.createdAt', 'desc')
            .limit(10)
            .execute(),
          db
            .selectFrom('bills')
            .select(eb => eb.fn.countAll<string>().as('count'))
            .where('societyId', '=', societyId)
            .where('paidAt', 'is', null)
            .where('dueDate', '<', day)
            .executeTakeFirstOrThrow(),
          db
            .selectFrom('bookings as b')
            .innerJoin('amenities as a', 'a.id', 'b.amenityId')
            .innerJoin('flats as f', 'f.id', 'b.flatId')
            .select([
              'b.id',
              'b.startDay',
              'b.endDay',
              'b.updatedAt',
              'a.name as amenity',
              'f.label as flat',
            ])
            .where('b.societyId', '=', societyId)
            .where('b.status', '=', 'confirmed')
            .where('b.updatedAt', '>=', recent)
            .orderBy('b.updatedAt', 'desc')
            .limit(5)
            .execute(),
          db
            .selectFrom('payments as p')
            .innerJoin('flats as f', 'f.id', 'p.flatId')
            .leftJoin('users as u', 'u.id', 'p.userId')
            .leftJoin('users as r', 'r.id', 'p.recordedByUserId')
            .select([
              'p.id',
              'p.amount',
              'p.method',
              'p.mode',
              'p.paidAt',
              'f.label as flat',
              'u.name as resident',
              'r.name as recordedBy',
            ])
            .where('p.societyId', '=', societyId)
            .where('p.status', '=', 'paid')
            .where('p.bookingId', 'is', null)
            .orderBy('p.paidAt', 'desc')
            .limit(PAYMENTS_SHOWN)
            .execute(),
          selectRequests(db)
            .where('r.societyId', '=', societyId)
            .where(eb =>
              eb.or([
                eb('r.createdAt', '>=', requestSince),
                eb('r.resolvedAt', '>=', requestSince),
              ]),
            )
            .orderBy('r.createdAt', 'desc')
            .limit(10)
            .execute(),
          db
            .selectFrom('paymentClaims')
            .select([
              sql<string>`count(*)`.as('count'),
              sql<Date | null>`min(created_at)`.as('oldest'),
            ])
            .where('societyId', '=', societyId)
            .where('status', '=', 'waiting')
            .executeTakeFirstOrThrow(),
        ]);

      type Item = z.infer<typeof notification>;
      const list: Item[] = [
        ...sos.map(row => {
          const alert = toAlert(row);
          return {
            id: `sos-${alert.id}`,
            kind: 'sos' as const,
            flat: alert.flat,
            guard: alert.firstResponder,
            ackSeconds: alert.ackSeconds,
            at: alert.raisedAt,
            needsAction: true,
            link: '/gate?tab=sos',
          };
        }),
        ...complaints.map(row => ({
          id: `cm-${row.id}`,
          kind: 'complaint' as const,
          flat: row.flat,
          title: row.title,
          late: row.late,
          raisedAt: row.createdAt.toISOString(),
          at: row.createdAt.toISOString(),
          needsAction: true,
          link: '/complaints',
        })),
        ...(Number(checks.count) > 0
          ? [
              {
                id: 'payment-checks',
                kind: 'payment_check' as const,
                count: Number(checks.count),
                at: checks.oldest?.toISOString() ?? new Date().toISOString(),
                needsAction: true,
                link: '/dues/checks',
              },
            ]
          : []),
        ...(Number(overdue.count) > 0
          ? [
              {
                id: 'dues-overdue',
                kind: 'dues' as const,
                count: Number(overdue.count),
                at: new Date().toISOString(),
                needsAction: true,
                link: '/dues',
              },
            ]
          : []),
        ...bookings.map(row => ({
          id: `bk-${row.id}`,
          kind: 'booking' as const,
          flat: row.flat,
          amenity: row.amenity,
          startDay: row.startDay,
          endDay: row.endDay,
          at: row.updatedAt.toISOString(),
          needsAction: false,
          link: '/amenities',
        })),
        ...payments.map(row => ({
          id: `pay-${row.id}`,
          kind: 'payment' as const,
          flat: row.flat,
          amount: row.amount,
          mode: row.mode,
          resident: row.resident ?? '',
          channel: row.mode === 'online' ? row.method : null,
          recordedBy: row.recordedBy,
          at: (row.paidAt ?? new Date()).toISOString(),
          needsAction: false,
          link: '/dues/payments',
        })),
        ...requests.map(row => {
          const item = toRequest(row);
          return {
            id: `req-${item.id}-${item.status}`,
            kind: 'request' as const,
            request: item,
            at: item.resolvedAt ?? item.requestedAt,
            needsAction: false,
            link: '/flats',
          };
        }),
      ];
      list.sort(
        (a, b) =>
          Number(b.needsAction) - Number(a.needsAction) ||
          Date.parse(b.at) - Date.parse(a.at),
      );
      return { notifications: list.slice(0, MAX_NOTIFICATIONS) };
    },
  );

  return Promise.resolve();
};
