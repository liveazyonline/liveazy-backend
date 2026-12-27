import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sql } from 'kysely';
import type { Database } from '../../db/database.js';
import { adminAt, flatUserIds } from '../../lib/access.js';
import { decodeCursor, page } from '../../lib/cursor.js';
import { AppError } from '../../lib/errors.js';
import { pushText } from '../../lib/push-text.js';
import {
  day,
  pageQuery,
  paged,
  societyItemParams,
  societyParams,
} from '../../lib/schemas.js';
import { today } from '../../lib/time.js';
import { adminOf, requireAdmin } from '../../plugins/auth.js';
import { lateFeeOn } from '../dues/bills.js';
import {
  claimSchema,
  isUniqueViolation,
  paymentSettings,
  rejectReason,
  selectClaims,
  toClaim,
  viewUrl,
  type ClaimRow,
} from '../dues/claims.js';
import { qrKind } from '../dues/upi.js';
import { periodOf } from '../dues/generate.js';
import {
  flatPending,
  lockFlat,
  nextReceipt,
  openBills,
  reallocate,
  receiptLabel,
} from '../dues/ledger.js';

// The office side of maintenance: how residents pay (the society's UPI QR), checking residents'
// payment screenshots, the dues of every flat, cash payments (entered and edited), reminders, and
// the log of every payment. Money always goes straight to the society.

const flatParams = societyParams.extend({ flatId: z.uuid() });
const money = z.number().int().min(1).max(10_000_000);
const NOTE_MAX = 200;
// A flat is reminded at most once in this time.
const REMIND_EVERY_MS = 24 * 60 * 60 * 1000;
const UPI_ID = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z0-9]{2,64}$/;

// ---------- Dues of a flat ----------

const dueSchema = z.object({
  flatId: z.uuid(),
  flat: z.string(),
  // Who pays: the tenant when the flat is let out, otherwise the owner ('' if nobody is in the app).
  residentName: z.string(),
  // The newest billed month; the row also covers older months still unpaid (`months`).
  periodStart: z.string().nullable(),
  months: z.number().int(),
  // The oldest unpaid bill's due date (or the current bill's when all are paid).
  dueDate: z.string().nullable(),
  billed: z.number().int(),
  lateFee: z.number().int(),
  lateFeeCapped: z.boolean(),
  paid: z.number().int(),
  pending: z.number().int(),
  status: z.enum(['paid', 'partly_paid', 'overdue', 'grace']),
  reminderSentAt: z.string().nullable(),
  // A screenshot from the resident is waiting to be checked.
  checking: z.boolean(),
});
type Due = z.infer<typeof dueSchema>;

async function duesOf(db: Database, societyId: string, flatIds: string[]) {
  if (flatIds.length === 0) {
    return new Map<string, Due>();
  }
  const day = today();
  const latest = await db
    .selectFrom('bills')
    .select(sql<string | null>`max(period_start)`.as('period'))
    .where('societyId', '=', societyId)
    .where('periodStart', '<=', periodOf(day))
    .executeTakeFirstOrThrow();
  const current = latest.period;
  const [flats, bills, people, reminders, waiting] = await Promise.all([
    db
      .selectFrom('flats')
      .select(['id', 'label'])
      .where('id', 'in', flatIds)
      .execute(),
    current
      ? db
          .selectFrom('bills as b')
          .selectAll('b')
          .select(
            sql<number>`(SELECT coalesce(sum(a.amount), 0)::int FROM payment_allocations a WHERE a.bill_id = b.id)`.as(
              'received',
            ),
          )
          .where('b.flatId', 'in', flatIds)
          .where('b.periodStart', '<=', current)
          .where(eb =>
            eb.or([
              eb('b.periodStart', '=', current),
              eb('b.paidAt', 'is', null),
            ]),
          )
          .orderBy('b.dueDate')
          .execute()
      : Promise.resolve([]),
    db
      .selectFrom('memberships')
      .select(['flatId', 'role', 'name'])
      .where('flatId', 'in', flatIds)
      .where('status', '=', 'active')
      .where('role', 'in', ['owner', 'tenant'])
      .orderBy('createdAt')
      .execute(),
    db
      .selectFrom('dueReminders')
      .select(['flatId', 'remindedAt'])
      .where('flatId', 'in', flatIds)
      .execute(),
    db
      .selectFrom('paymentClaims')
      .select('flatId')
      .where('flatId', 'in', flatIds)
      .where('status', '=', 'waiting')
      .execute(),
  ]);
  const dues = new Map<string, Due>();
  for (const flat of flats) {
    const own = bills.filter(b => b.flatId === flat.id);
    const open = own.filter(b => !b.paidAt);
    let billed = 0;
    let lateFee = 0;
    let paid = 0;
    let pending = 0;
    let capped = false;
    let overdue = false;
    for (const bill of own) {
      const received = bill.received;
      const fee = bill.paidAt
        ? (bill.lateFeeCharged ?? 0)
        : lateFeeOn(bill, day);
      billed += bill.amount;
      lateFee += fee;
      paid += received;
      if (!bill.paidAt) {
        pending += Math.max(0, bill.amount + fee - received);
        overdue ||= day >= bill.lateFeeFrom;
        capped ||=
          bill.lateFeeType === 'per_day' &&
          bill.lateFeeCap !== null &&
          fee >= bill.lateFeeCap;
      }
    }
    const tenant = people.find(
      p => p.flatId === flat.id && p.role === 'tenant',
    );
    const owner = people.find(p => p.flatId === flat.id && p.role === 'owner');
    dues.set(flat.id, {
      flatId: flat.id,
      flat: flat.label,
      residentName: (tenant ?? owner)?.name ?? '',
      periodStart: current,
      months: own.length,
      dueDate: (open[0] ?? own.at(-1))?.dueDate ?? null,
      billed,
      lateFee,
      lateFeeCapped: capped,
      paid,
      pending,
      status:
        pending === 0
          ? 'paid'
          : paid > 0
            ? 'partly_paid'
            : overdue
              ? 'overdue'
              : 'grace',
      reminderSentAt:
        reminders.find(r => r.flatId === flat.id)?.remindedAt.toISOString() ??
        null,
      checking: waiting.some(w => w.flatId === flat.id),
    });
  }
  return dues;
}

async function dueOf(db: Database, societyId: string, flatId: string) {
  const due = (await duesOf(db, societyId, [flatId])).get(flatId);
  if (!due) {
    throw new AppError('NOT_FOUND');
  }
  return due;
}

// The flat must be in the society (checked beside the admin check).
async function flatIn(db: Database, societyId: string, flatId: string) {
  const flat = await db
    .selectFrom('flats')
    .select(['id', 'label'])
    .where('id', '=', flatId)
    .where('societyId', '=', societyId)
    .executeTakeFirst();
  if (!flat) {
    throw new AppError('NOT_FOUND');
  }
  return flat;
}

// ---------- Payments ----------

const paymentSchema = z.object({
  id: z.uuid(),
  flatId: z.uuid(),
  flat: z.string(),
  // Who paid (the resident in the app or with the screenshot), or the flat's resident for cash.
  residentName: z.string(),
  amount: z.number().int(),
  mode: z.enum(['online', 'upi_qr', 'cash']),
  // Online only: "UPI", "Card", "Net banking".
  channel: z.string().nullable(),
  // The months it paid (first day of each).
  periods: z.array(z.string()),
  paidOn: z.string(),
  recordedAt: z.string(),
  // Cash: who entered it; QR: who checked it; online: null.
  recordedBy: z.string().nullable(),
  receiptNo: z.string().nullable(),
  note: z.string(),
  utr: z.string().nullable(),
  edits: z.array(
    z.object({
      at: z.string(),
      by: z.string(),
      amount: z.number().int(),
      paidOn: z.string(),
      note: z.string(),
    }),
  ),
});

function selectPayments(db: Database) {
  return db
    .selectFrom('payments as p')
    .innerJoin('flats as f', 'f.id', 'p.flatId')
    .leftJoin('users as u', 'u.id', 'p.userId')
    .leftJoin('users as r', 'r.id', 'p.recordedByUserId')
    .select([
      'p.id',
      'p.flatId',
      'f.label as flat',
      'p.amount',
      'p.mode',
      'p.method',
      'p.paidOn',
      'p.paidAt',
      'p.createdAt',
      'r.name as recordedBy',
      'p.receiptNo',
      'p.note',
      'p.utr',
      sql<string>`coalesce(u.name, (SELECT m.name FROM memberships m WHERE m.flat_id = p.flat_id AND m.status = 'active' AND m.role IN ('owner', 'tenant') ORDER BY m.role = 'tenant' DESC, m.created_at LIMIT 1), '')`.as(
        'residentName',
      ),
      sql<
        string[]
      >`ARRAY(SELECT b.period_start::text FROM payment_allocations a JOIN bills b ON b.id = a.bill_id WHERE a.payment_id = p.id ORDER BY b.period_start)`.as(
        'periods',
      ),
    ])
    .where('p.status', '=', 'paid')
    .where('p.bookingId', 'is', null);
}

type PaymentRow = Awaited<
  ReturnType<ReturnType<typeof selectPayments>['executeTakeFirstOrThrow']>
>;

async function toPayments(db: Database, rows: PaymentRow[]) {
  const edits =
    rows.length > 0
      ? await db
          .selectFrom('paymentEdits as e')
          .innerJoin('users as u', 'u.id', 'e.editedByUserId')
          .select([
            'e.paymentId',
            'e.editedAt',
            'u.name',
            'e.amount',
            'e.paidOn',
            'e.note',
          ])
          .where(
            'e.paymentId',
            'in',
            rows.map(r => r.id),
          )
          .orderBy('e.editedAt')
          .execute()
      : [];
  return rows.map(row => ({
    id: row.id,
    flatId: row.flatId,
    flat: row.flat,
    residentName: row.residentName,
    amount: row.amount,
    mode: row.mode,
    channel: row.mode === 'online' ? row.method : null,
    periods: row.periods,
    paidOn: row.paidOn ?? '',
    recordedAt: row.createdAt.toISOString(),
    recordedBy: row.recordedBy,
    receiptNo: receiptLabel(row.receiptNo),
    note: row.note,
    utr: row.utr,
    edits: edits
      .filter(e => e.paymentId === row.id)
      .map(e => ({
        at: e.editedAt.toISOString(),
        by: e.name,
        amount: e.amount,
        paidOn: e.paidOn,
        note: e.note,
      })),
  }));
}

async function paymentById(db: Database, societyId: string, id: string) {
  const row = await selectPayments(db)
    .where('p.id', '=', id)
    .where('p.societyId', '=', societyId)
    .executeTakeFirst();
  if (!row) {
    throw new AppError('NOT_FOUND');
  }
  const [payment] = await toPayments(db, [row]);
  if (!payment) {
    throw new AppError('NOT_FOUND');
  }
  return payment;
}

const cashBody = z.object({
  amount: money,
  paidOn: day,
  // Money received by UPI straight to the society: its reference number, so the same payment
  // can't also be claimed with a screenshot.
  utr: z
    .string()
    .regex(/^\d{12}$/)
    .nullable()
    .default(null),
  note: z.string().trim().max(NOTE_MAX).default(''),
});

// ---------- Screenshots to check ----------

const claimItem = claimSchema.extend({
  flatId: z.uuid(),
  flat: z.string(),
  submittedBy: z.string(),
  submittedByPhone: z.string(),
  // A link to view the screenshot (an hour or more); null when storage isn't set up.
  screenshotUrl: z.string().nullable(),
  decidedBy: z.string().nullable(),
  // Waiting only: what the flat still has to pay now, to compare with the amount.
  pendingNow: z.number().int().nullable(),
  // Other screenshots with the same UPI reference number (any flat, any state).
  sameUtr: z.array(
    z.object({ flat: z.string(), status: z.string(), submittedAt: z.string() }),
  ),
  // Warnings for the office (see the plan's "ways a resident could cheat"):
  // the same screenshot file sent before (any flat, any state),
  sameShot: z.array(
    z.object({ flat: z.string(), status: z.string(), submittedAt: z.string() }),
  ),
  // how many of this flat's screenshots were "not found" in the last 6 months,
  notFoundBefore: z.number().int(),
  // and whether the admin looking at it lives in this flat (someone else should check it).
  ownFlat: z.boolean(),
});

const claimsQuery = pageQuery.extend({
  status: z.enum(['waiting', 'approved', 'rejected']).default('waiting'),
});

// ---------- Settings ----------

const settingsSchema = z.object({
  mode: z.enum(['manual', 'gateway']),
  manual: z.object({
    // The text inside the society's QR; null when the QR is made from the UPI ID and name.
    qrPayload: z.string().nullable(),
    upiId: z.string().nullable(),
    payeeName: z.string().nullable(),
    note: z.string(),
  }),
  // Residents can pay by QR (UPI ID and name are set).
  manualReady: z.boolean(),
});

const settingsBody = z.object({
  mode: z.enum(['manual', 'gateway']),
  manual: z.object({
    qrPayload: z.string().trim().max(1000).nullable().default(null),
    upiId: z.string().trim().regex(UPI_ID),
    payeeName: z.string().trim().min(1).max(100),
    note: z.string().trim().max(NOTE_MAX).default(''),
  }),
});

export const duesAdminRoutes: FastifyPluginAsyncZod = app => {
  const { db, notifier, storage, log } = app;
  const adminId = (req: Parameters<typeof adminOf>[0]) => adminOf(req).id;

  const notifyFlat = (
    flatId: string,
    push: Parameters<typeof notifier.send>[2],
  ) => {
    notifier.send('resident', flatUserIds(db, flatId), push);
  };

  // ----- Settings -----

  const readSettings = async (societyId: string) => {
    const { row, manualReady } = await paymentSettings(db, societyId);
    return {
      mode: row?.mode ?? 'manual',
      manual: {
        qrPayload: row?.qrPayload ?? null,
        upiId: row?.upiId ?? null,
        payeeName: row?.payeeName ?? null,
        note: row?.note ?? '',
      },
      manualReady,
    } satisfies z.infer<typeof settingsSchema>;
  };

  app.get(
    '/societies/:societyId/settings/payments',
    {
      onRequest: requireAdmin,
      schema: { params: societyParams, response: { 200: settingsSchema } },
    },
    async req => {
      const { societyId } = req.params;
      await adminAt(db, adminId(req), societyId);
      return readSettings(societyId);
    },
  );

  // Saves the QR setup. The online gateway can't be chosen until it is built.
  app.put(
    '/societies/:societyId/settings/payments',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        body: settingsBody,
        response: { 200: settingsSchema },
      },
    },
    async req => {
      const { societyId } = req.params;
      const userId = adminId(req);
      await adminAt(db, userId, societyId);
      const { mode, manual } = req.body;
      if (mode === 'gateway') {
        throw new AppError('GATEWAY_NOT_READY');
      }
      // The QR must pay the UPI ID typed (or be a Bharat QR, which is shown as it is).
      if (manual.qrPayload && !qrKind(manual.qrPayload, manual.upiId)) {
        throw new AppError('VALIDATION_FAILED', {
          fields: ['manual.qrPayload'],
        });
      }
      const values = {
        mode,
        qrPayload: manual.qrPayload,
        upiId: manual.upiId,
        payeeName: manual.payeeName,
        note: manual.note,
        updatedByUserId: userId,
      };
      await db
        .insertInto('societyPaymentSettings')
        .values({ ...values, societyId })
        .onConflict(oc => oc.column('societyId').doUpdateSet(values))
        .execute();
      return readSettings(societyId);
    },
  );

  // ----- Screenshots to check -----

  const toClaimItems = async (
    societyId: string,
    rows: ClaimRow[],
    adminUserId: string,
  ) => {
    if (rows.length === 0) {
      return [];
    }
    const waitingFlats = [
      ...new Set(rows.filter(r => r.status === 'waiting').map(r => r.flatId)),
    ];
    const flatIds = [...new Set(rows.map(r => r.flatId))];
    const utrs = [...new Set(rows.map(r => r.utr))];
    const hashes = [
      ...new Set(
        rows.flatMap(r => (r.screenshotHash ? [r.screenshotHash] : [])),
      ),
    ];
    const sameOf = (column: 'c.utr' | 'c.screenshotHash', values: string[]) =>
      values.length > 0
        ? db
            .selectFrom('paymentClaims as c')
            .innerJoin('flats as f', 'f.id', 'c.flatId')
            .select([
              'c.id',
              'c.utr',
              'c.screenshotHash',
              'f.label',
              'c.status',
              'c.createdAt',
            ])
            .where('c.societyId', '=', societyId)
            .where(column, 'in', values)
            .execute()
        : Promise.resolve([]);
    const [bills, same, sameShots, notFound, mine, urls] = await Promise.all([
      openBills(db, waitingFlats),
      sameOf('c.utr', utrs),
      sameOf('c.screenshotHash', hashes),
      db
        .selectFrom('paymentClaims')
        .select(['flatId', sql<number>`count(*)::int`.as('n')])
        .where('societyId', '=', societyId)
        .where('flatId', 'in', flatIds)
        .where('status', '=', 'rejected')
        .where('decidedAt', '>', new Date(Date.now() - 183 * 86_400_000))
        .groupBy('flatId')
        .execute(),
      db
        .selectFrom('memberships')
        .select('flatId')
        .where('userId', '=', adminUserId)
        .where('flatId', 'in', flatIds)
        .where('status', '=', 'active')
        .execute(),
      Promise.all(rows.map(r => viewUrl(storage, r.screenshotKey))),
    ]);
    const others = (
      list: typeof same,
      row: ClaimRow,
      match: (s: (typeof same)[number]) => boolean,
    ) =>
      list
        .filter(s => s.id !== row.id && match(s))
        .map(s => ({
          flat: s.label,
          status: s.status,
          submittedAt: s.createdAt.toISOString(),
        }));
    return rows.map((row, i) => ({
      ...toClaim(row),
      flatId: row.flatId,
      flat: row.flat,
      submittedBy: row.submittedBy,
      submittedByPhone: row.submittedByPhone,
      screenshotUrl: urls[i] ?? null,
      decidedBy: row.decidedBy,
      // For a screenshot of one bill, that bill's pending amount (0 if it got paid meanwhile).
      pendingNow:
        row.status !== 'waiting'
          ? null
          : row.billId
            ? (bills.find(b => b.id === row.billId)?.pending ?? 0)
            : bills
                .filter(b => b.flatId === row.flatId)
                .reduce((sum, b) => sum + b.pending, 0),
      sameUtr: others(same, row, s => s.utr === row.utr),
      sameShot: row.screenshotHash
        ? others(sameShots, row, s => s.screenshotHash === row.screenshotHash)
        : [],
      notFoundBefore:
        (notFound.find(n => n.flatId === row.flatId)?.n ?? 0) -
        (row.status === 'rejected' ? 1 : 0),
      ownFlat: mine.some(m => m.flatId === row.flatId),
    }));
  };

  const claimById = async (
    societyId: string,
    id: string,
    adminUserId: string,
  ) => {
    const row = await selectClaims(db)
      .where('c.id', '=', id)
      .where('c.societyId', '=', societyId)
      .executeTakeFirst();
    if (!row) {
      throw new AppError('NOT_FOUND');
    }
    const [item] = await toClaimItems(societyId, [row], adminUserId);
    if (!item) {
      throw new AppError('NOT_FOUND');
    }
    return item;
  };

  // Waiting: oldest first (first come, first checked). Approved / not found: newest first.
  app.get(
    '/societies/:societyId/billing/claims',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        querystring: claimsQuery,
        response: { 200: paged('claims', claimItem) },
      },
    },
    async req => {
      const { societyId } = req.params;
      const { status, limit, cursor } = req.query;
      const after = decodeCursor(cursor);
      const asc = status === 'waiting';
      const [, rows] = await Promise.all([
        adminAt(db, adminId(req), societyId),
        selectClaims(db)
          .where('c.societyId', '=', societyId)
          .where('c.status', '=', status)
          .$if(after !== null, qb =>
            qb.where(
              asc
                ? sql<boolean>`(c.created_at, c.id) > (${new Date(after?.at ?? 0)}, ${after?.id ?? ''}::uuid)`
                : sql<boolean>`(c.created_at, c.id) < (${new Date(after?.at ?? 0)}, ${after?.id ?? ''}::uuid)`,
            ),
          )
          .orderBy('c.createdAt', asc ? 'asc' : 'desc')
          .orderBy('c.id', asc ? 'asc' : 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(rows, limit, r =>
        r.createdAt.toISOString(),
      );
      return {
        claims: await toClaimItems(societyId, items, adminId(req)),
        nextCursor,
      };
    },
  );

  // Received: records the payment (the amount actually received; it pays the screenshot's bill
  // first, any rest goes to the oldest bills), makes the receipt and tells the resident.
  app.post(
    '/societies/:societyId/billing/claims/:id/approve',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyItemParams,
        // `bankChecked`: the admin ticked "I found this payment in the society's bank statement";
        // the amount and day are what the bank shows (the screen doesn't fill them in).
        body: z.object({
          amount: money,
          paidOn: day,
          bankChecked: z.literal(true),
        }),
        response: { 200: claimItem },
      },
    },
    async req => {
      const { societyId, id } = req.params;
      const { amount, paidOn } = req.body;
      const userId = adminId(req);
      await adminAt(db, userId, societyId);
      if (paidOn > today()) {
        throw new AppError('VALIDATION_FAILED', { fields: ['paidOn'] });
      }
      const claim = await db
        .transaction()
        .execute(async trx => {
          const row = await trx
            .selectFrom('paymentClaims')
            .selectAll()
            .where('id', '=', id)
            .where('societyId', '=', societyId)
            .executeTakeFirst();
          if (!row) {
            throw new AppError('NOT_FOUND');
          }
          await lockFlat(trx, row.flatId);
          const fresh = await trx
            .selectFrom('paymentClaims')
            .select('status')
            .where('id', '=', id)
            .executeTakeFirstOrThrow();
          if (fresh.status !== 'waiting') {
            throw new AppError('CLAIM_DECIDED');
          }
          const pending = await flatPending(trx, row.flatId);
          if (pending === 0) {
            throw new AppError('NOTHING_PENDING');
          }
          if (amount > pending) {
            throw new AppError('AMOUNT_TOO_HIGH');
          }
          const payment = await trx
            .insertInto('payments')
            .values({
              societyId,
              flatId: row.flatId,
              billId: row.billId,
              userId: row.submittedByUserId,
              amount,
              status: 'paid',
              gateway: 'upi_qr',
              mode: 'upi_qr',
              paidAt: sql<Date>`now()`,
              paidOn,
              utr: row.utr,
              recordedByUserId: userId,
              receiptNo: await nextReceipt(trx, societyId),
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await trx
            .updateTable('paymentClaims')
            .set({
              status: 'approved',
              paymentId: payment.id,
              decidedByUserId: userId,
              decidedAt: sql<Date>`now()`,
            })
            .where('id', '=', id)
            .execute();
          await reallocate(trx, row.flatId);
          return row;
        })
        .catch((error: unknown) => {
          throw isUniqueViolation(error) ? new AppError('UTR_USED') : error;
        });
      const item = await claimById(societyId, id, userId);
      notifyFlat(claim.flatId, {
        type: 'payment_received',
        data: { paymentId: item.paymentId ?? '', flatId: claim.flatId },
        text: pushText('paymentReceived', {
          amount: amount.toLocaleString('en-IN'),
          flat: item.flat,
        }),
      });
      return item;
    },
  );

  // Not found in the bank: the resident is told why and can send it again.
  app.post(
    '/societies/:societyId/billing/claims/:id/reject',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyItemParams,
        body: z.object({
          reason: rejectReason,
          note: z.string().trim().max(NOTE_MAX).default(''),
        }),
        response: { 200: claimItem },
      },
    },
    async req => {
      const { societyId, id } = req.params;
      const userId = adminId(req);
      await adminAt(db, userId, societyId);
      const row = await db
        .updateTable('paymentClaims')
        .set({
          status: 'rejected',
          rejectReason: req.body.reason,
          rejectNote: req.body.note === '' ? null : req.body.note,
          decidedByUserId: userId,
          decidedAt: sql<Date>`now()`,
        })
        .where('id', '=', id)
        .where('societyId', '=', societyId)
        .where('status', '=', 'waiting')
        .returning(['flatId', 'amount'])
        .executeTakeFirst();
      const item = await claimById(societyId, id, userId);
      if (!row) {
        throw new AppError('CLAIM_DECIDED');
      }
      notifyFlat(row.flatId, {
        type: 'payment_not_found',
        data: { claimId: id, flatId: row.flatId },
        text: pushText('paymentNotFound', {
          amount: row.amount.toLocaleString('en-IN'),
          flat: item.flat,
        }),
      });
      return item;
    },
  );

  // ----- Dues -----

  // One row per flat that has bills, by flat label.
  app.get(
    '/societies/:societyId/billing/dues',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        querystring: pageQuery.extend({ block: z.string().max(10).optional() }),
        response: { 200: paged('dues', dueSchema) },
      },
    },
    async req => {
      const { societyId } = req.params;
      const { block, limit, cursor } = req.query;
      const after = decodeCursor(cursor, z.string().max(100));
      const [, flats] = await Promise.all([
        adminAt(db, adminId(req), societyId),
        db
          .selectFrom('flats as f')
          .leftJoin('blocks as bl', 'bl.id', 'f.blockId')
          .select(['f.id', 'f.label'])
          .where('f.societyId', '=', societyId)
          .where(eb =>
            eb.exists(
              eb
                .selectFrom('bills as b')
                .select('b.id')
                .whereRef('b.flatId', '=', 'f.id'),
            ),
          )
          .$if(block !== undefined, qb => qb.where('bl.name', '=', block ?? ''))
          .$if(after !== null, qb =>
            qb.where(
              sql<boolean>`(f.label, f.id) > (${after?.at ?? ''}, ${after?.id ?? ''}::uuid)`,
            ),
          )
          .orderBy('f.label')
          .orderBy('f.id')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(flats, limit, f => f.label);
      const dues = await duesOf(
        db,
        societyId,
        items.map(f => f.id),
      );
      return {
        dues: items.flatMap(f => dues.get(f.id) ?? []),
        nextCursor,
      };
    },
  );

  // Cash received at the office: at most what is pending, oldest bill first, with a receipt.
  app.post(
    '/societies/:societyId/billing/dues/:flatId/payments',
    {
      onRequest: requireAdmin,
      schema: {
        params: flatParams,
        body: cashBody,
        response: { 201: dueSchema },
      },
    },
    async (req, reply) => {
      const { societyId, flatId } = req.params;
      const { amount, paidOn, note, utr } = req.body;
      const userId = adminId(req);
      const [, flat] = await Promise.all([
        adminAt(db, userId, societyId),
        flatIn(db, societyId, flatId),
      ]);
      if (paidOn > today()) {
        throw new AppError('VALIDATION_FAILED', { fields: ['paidOn'] });
      }
      const paymentId = await db
        .transaction()
        .execute(async trx => {
          await lockFlat(trx, flatId);
          const pending = await flatPending(trx, flatId);
          if (pending === 0) {
            throw new AppError('NOTHING_PENDING');
          }
          if (amount > pending) {
            throw new AppError('AMOUNT_TOO_HIGH');
          }
          const row = await trx
            .insertInto('payments')
            .values({
              societyId,
              flatId,
              amount,
              status: 'paid',
              gateway: 'cash',
              mode: 'cash',
              paidAt: sql<Date>`now()`,
              paidOn,
              note,
              utr,
              recordedByUserId: userId,
              receiptNo: await nextReceipt(trx, societyId),
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await reallocate(trx, flatId);
          return row.id;
        })
        .catch((error: unknown) => {
          throw isUniqueViolation(error) ? new AppError('UTR_USED') : error;
        });
      notifyFlat(flatId, {
        type: 'payment_received',
        data: { paymentId, flatId },
        text: pushText('paymentReceived', {
          amount: amount.toLocaleString('en-IN'),
          flat: flat.label,
        }),
      });
      return reply.status(201).send(await dueOf(db, societyId, flatId));
    },
  );

  // Taken back after it was recorded (a UPI dispute, a bounced transfer): the payment stops paying
  // its bills (they are due again), its receipt is cancelled and the flat is told. Checked QR and
  // cash payments only (online payments are refunded through the gateway).
  app.post(
    '/societies/:societyId/billing/payments/:id/reverse',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyItemParams,
        body: z.object({ reason: z.string().trim().min(1).max(NOTE_MAX) }),
        response: { 204: z.null() },
      },
    },
    async (req, reply) => {
      const { societyId, id } = req.params;
      const userId = adminId(req);
      await adminAt(db, userId, societyId);
      const payment = await db.transaction().execute(async trx => {
        const row = await trx
          .selectFrom('payments as p')
          .innerJoin('flats as f', 'f.id', 'p.flatId')
          .select(['p.flatId', 'p.amount', 'p.status', 'p.mode', 'f.label'])
          .where('p.id', '=', id)
          .where('p.societyId', '=', societyId)
          .where('p.bookingId', 'is', null)
          .executeTakeFirst();
        if (!row) {
          throw new AppError('NOT_FOUND');
        }
        await lockFlat(trx, row.flatId);
        const updated = await trx
          .updateTable('payments')
          .set({
            status: 'reversed',
            reversedAt: sql<Date>`now()`,
            reversedByUserId: userId,
            reverseReason: req.body.reason,
          })
          .where('id', '=', id)
          .where('status', '=', 'paid')
          .where('mode', 'in', ['upi_qr', 'cash'])
          .executeTakeFirst();
        if (updated.numUpdatedRows === 0n) {
          throw new AppError('NOT_REVERSIBLE');
        }
        await reallocate(trx, row.flatId);
        return row;
      });
      notifyFlat(payment.flatId, {
        type: 'payment_reversed',
        data: { paymentId: id, flatId: payment.flatId },
        text: pushText('paymentReversed', {
          amount: payment.amount.toLocaleString('en-IN'),
          flat: payment.label,
        }),
      });
      return reply.status(204).send(null);
    },
  );

  // Sends "₹… is pending" to the flat's people, at most once a day: a second try answers with the
  // earlier time and sends nothing.
  const remind = async (
    societyId: string,
    flatId: string,
    flatLabel: string,
    pending: number,
    userId: string,
  ) => {
    const row = await db
      .insertInto('dueReminders')
      .values({
        flatId,
        societyId,
        remindedAt: new Date(),
        remindedByUserId: userId,
      })
      .onConflict(oc =>
        oc
          .column('flatId')
          .doUpdateSet({ remindedAt: new Date(), remindedByUserId: userId })
          .where(
            'dueReminders.remindedAt',
            '<',
            new Date(Date.now() - REMIND_EVERY_MS),
          ),
      )
      .returning('flatId')
      .executeTakeFirst();
    if (row) {
      notifyFlat(flatId, {
        type: 'dues_reminder',
        data: { flatId },
        text: pushText('duesReminder', {
          amount: pending.toLocaleString('en-IN'),
          flat: flatLabel,
        }),
      });
    }
    return !!row;
  };

  app.post(
    '/societies/:societyId/billing/dues/:flatId/remind',
    {
      onRequest: requireAdmin,
      schema: { params: flatParams, response: { 200: dueSchema } },
    },
    async req => {
      const { societyId, flatId } = req.params;
      const userId = adminId(req);
      const [, flat, pending] = await Promise.all([
        adminAt(db, userId, societyId),
        flatIn(db, societyId, flatId),
        flatPending(db, flatId),
      ]);
      if (pending === 0) {
        throw new AppError('NOTHING_PENDING');
      }
      await remind(societyId, flatId, flat.label, pending, userId);
      return dueOf(db, societyId, flatId);
    },
  );

  // Every flat with something pending, except those reminded in the last day or with a
  // screenshot waiting to be checked.
  app.post(
    '/societies/:societyId/billing/dues/remind-all',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        response: { 200: z.object({ sent: z.number().int() }) },
      },
    },
    async req => {
      const { societyId } = req.params;
      const userId = adminId(req);
      const [, flats] = await Promise.all([
        adminAt(db, userId, societyId),
        db
          .selectFrom('flats as f')
          .select(['f.id', 'f.label'])
          .where('f.societyId', '=', societyId)
          .where(eb =>
            eb.exists(
              eb
                .selectFrom('bills as b')
                .select('b.id')
                .whereRef('b.flatId', '=', 'f.id')
                .where('b.paidAt', 'is', null),
            ),
          )
          .where(eb =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom('paymentClaims as c')
                  .select('c.id')
                  .whereRef('c.flatId', '=', 'f.id')
                  .where('c.status', '=', 'waiting'),
              ),
            ),
          )
          .execute(),
      ]);
      const bills = await openBills(
        db,
        flats.map(f => f.id),
      );
      let sent = 0;
      for (const flat of flats) {
        const pending = bills
          .filter(b => b.flatId === flat.id)
          .reduce((sum, b) => sum + b.pending, 0);
        if (
          pending > 0 &&
          (await remind(societyId, flat.id, flat.label, pending, userId))
        ) {
          sent += 1;
        }
      }
      log.info({ societyId, sent }, 'Dues reminders sent');
      return { sent };
    },
  );

  // ----- Payment log -----

  // Every maintenance payment, newest first: online, QR and cash.
  app.get(
    '/societies/:societyId/billing/payments',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyParams,
        querystring: pageQuery.extend({
          flatId: z.uuid().optional(),
          mode: z.enum(['online', 'upi_qr', 'cash']).optional(),
        }),
        response: { 200: paged('payments', paymentSchema) },
      },
    },
    async req => {
      const { societyId } = req.params;
      const { flatId, mode, limit, cursor } = req.query;
      const after = decodeCursor(cursor);
      const [, rows] = await Promise.all([
        adminAt(db, adminId(req), societyId),
        selectPayments(db)
          .where('p.societyId', '=', societyId)
          .$if(flatId !== undefined, qb =>
            qb.where('p.flatId', '=', flatId ?? ''),
          )
          .$if(mode !== undefined, qb =>
            qb.where('p.mode', '=', mode ?? 'cash'),
          )
          .$if(after !== null, qb =>
            qb.where(
              sql<boolean>`(p.paid_at, p.id) < (${new Date(after?.at ?? 0)}, ${after?.id ?? ''}::uuid)`,
            ),
          )
          .orderBy('p.paidAt', 'desc')
          .orderBy('p.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(
        rows,
        limit,
        r => r.paidAt?.toISOString() ?? '',
      );
      return { payments: await toPayments(db, items), nextCursor };
    },
  );

  // Corrects a cash payment. The old values are kept; the bills are worked out again (one can
  // become unpaid). Online and QR payments can't be changed.
  app.patch(
    '/societies/:societyId/billing/payments/:id',
    {
      onRequest: requireAdmin,
      schema: {
        params: societyItemParams,
        body: cashBody,
        response: { 200: paymentSchema },
      },
    },
    async req => {
      const { societyId, id } = req.params;
      const { amount, paidOn, note } = req.body;
      const userId = adminId(req);
      await adminAt(db, userId, societyId);
      if (paidOn > today()) {
        throw new AppError('VALIDATION_FAILED', { fields: ['paidOn'] });
      }
      await db.transaction().execute(async trx => {
        const old = await trx
          .selectFrom('payments')
          .select(['flatId', 'mode', 'amount', 'paidOn', 'note'])
          .where('id', '=', id)
          .where('societyId', '=', societyId)
          .where('status', '=', 'paid')
          .where('bookingId', 'is', null)
          .executeTakeFirst();
        if (!old) {
          throw new AppError('NOT_FOUND');
        }
        if (old.mode !== 'cash') {
          throw new AppError('NOT_EDITABLE');
        }
        await lockFlat(trx, old.flatId);
        const pending = await flatPending(trx, old.flatId);
        if (amount > pending + old.amount) {
          throw new AppError('AMOUNT_TOO_HIGH');
        }
        await trx
          .insertInto('paymentEdits')
          .values({
            paymentId: id,
            amount: old.amount,
            paidOn: old.paidOn ?? paidOn,
            note: old.note,
            editedByUserId: userId,
          })
          .execute();
        await trx
          .updateTable('payments')
          .set({ amount, paidOn, note })
          .where('id', '=', id)
          .execute();
        await reallocate(trx, old.flatId);
      });
      return paymentById(db, societyId, id);
    },
  );

  return Promise.resolve();
};
