import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { clientId, day, flatParams } from '../../lib/schemas.js';
import { addDays, today } from '../../lib/time.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import { photoUploadBody } from '../complaints/schemas.js';
import { callerIn } from '../households/members.js';
import {
  UTR,
  claimSchema,
  isUniqueViolation,
  paymentSettings,
  screenshotFingerprint,
  selectClaims,
  toClaim,
} from './claims.js';
import type { Database } from '../../db/database.js';
import { lockFlat, openBills } from './ledger.js';
import { requireIosClient } from './ios-client.js';
import { billPayUri, iosAppLinks, iosAppList } from './upi.js';

// Paying maintenance by the society's UPI QR: how to pay, the screenshot upload, and sending the
// screenshot with the UPI reference number for the office to check.

// How far back a payment day may be.
const PAID_ON_DAYS = 60;
// A decided claim stays on the Dues tab this long (the resident sees "Paid" or "not found").
const SHOW_DECIDED_DAYS = 30;

const payManual = z.object({
  upiId: z.string(),
  payeeName: z.string(),
  note: z.string(),
});

const appLink = z.object({
  id: z.string(),
  name: z.string(),
  // The iOS URL scheme to check with canOpenURL before showing the app.
  scheme: z.string(),
  url: z.string(),
});

const payBill = z.object({
  id: z.uuid(),
  // Put in the UPI payment note so the office can match the payment to this bill.
  ref: z.string(),
  periodStart: z.string(),
  dueDate: z.string(),
  amount: z.number().int(),
  lateFee: z.number().int(),
  pending: z.number().int(),
  // The QR to scan for this bill (draw it from this text), and whether the amount and the
  // reference are already in it (false for Bharat QRs: the resident types them).
  payUri: z.string(),
  prefilled: z.boolean(),
  // This bill's latest screenshot (waiting, or decided in the last 30 days).
  claim: claimSchema.nullable(),
});

const payInfo = z.object({
  // How this society takes payments; null until the office sets it up.
  mode: z.enum(['manual', 'gateway']).nullable(),
  // Everything still to pay today, late fees included.
  pending: z.number().int(),
  // The QR way: shown only when it is fully set up.
  manual: payManual.nullable(),
  // The flat's latest screenshot: waiting, or decided in the last 30 days. Null otherwise.
  claim: claimSchema.nullable(),
  // Each unpaid bill, oldest first: residents pay them one at a time. `claim` is that bill's
  // latest screenshot (waiting, or decided in the last 30 days).
  bills: z.array(payBill),
});

// One bill's payment: what the Pay screen needs, nothing about the other bills.
const billPay = z.object({
  manual: payManual,
  bill: payBill,
});

const claimBody = z.object({
  // The bill this payment is for.
  billId: z.uuid(),
  amount: z.number().int().min(1).max(10_000_000),
  paidOn: day,
  utr: z.string().regex(UTR),
  screenshotKey: z.string().max(300),
  clientId,
});

// What paying one bill needs: the society's QR settings and the bill, still open. QR_NOT_SET_UP
// when the society can't take QR payments yet; NOTHING_PENDING when the bill is paid (or isn't
// this flat's).
async function payableBill(
  db: Database,
  societyId: string,
  flatId: string,
  billId: string,
) {
  const [settings, bills] = await Promise.all([
    paymentSettings(db, societyId),
    openBills(db, [flatId]),
  ]);
  const { row } = settings;
  if (row?.mode !== 'manual' || !settings.manualReady) {
    throw new AppError('QR_NOT_SET_UP');
  }
  const bill = bills.find(item => item.id === billId);
  if (!bill) {
    throw new AppError('NOTHING_PENDING');
  }
  const upi = {
    qrPayload: row.qrPayload ?? null,
    upiId: row.upiId ?? '',
    payeeName: row.payeeName ?? '',
  };
  return { row, upi, bill };
}

export const payRoutes: FastifyPluginAsyncZod = app => {
  const { db, storage } = app;

  app.get(
    '/flats/:flatId/pay',
    {
      onRequest: requireResident,
      schema: { params: flatParams, response: { 200: payInfo } },
    },
    async request => {
      const { flatId } = request.params;
      const caller = await callerIn(db, residentOf(request).id, flatId);
      const [settings, bills, claims] = await Promise.all([
        paymentSettings(db, caller.societyId),
        openBills(db, [flatId]),
        selectClaims(db)
          .where('c.flatId', '=', flatId)
          .where(eb =>
            eb.or([
              eb('c.status', '=', 'waiting'),
              eb(
                'c.decidedAt',
                '>',
                new Date(Date.now() - SHOW_DECIDED_DAYS * 86_400_000),
              ),
            ]),
          )
          .orderBy('c.createdAt', 'desc')
          .execute(),
      ]);
      const { row } = settings;
      const claim = claims[0];
      const pending = bills.reduce((sum, bill) => sum + bill.pending, 0);
      const ready = row?.mode === 'manual' && settings.manualReady;
      const upi = {
        qrPayload: row?.qrPayload ?? null,
        upiId: row?.upiId ?? '',
        payeeName: row?.payeeName ?? '',
      };
      return {
        mode: row?.mode ?? null,
        pending,
        manual: ready
          ? {
              upiId: upi.upiId,
              payeeName: upi.payeeName,
              note: row.note,
            }
          : null,
        claim: claim ? toClaim(claim) : null,
        bills: bills.map(bill => {
          const latest = claims.find(c => c.billId === bill.id);
          return {
            id: bill.id,
            ref: bill.ref,
            periodStart: bill.periodStart,
            dueDate: bill.dueDate,
            amount: bill.amount,
            lateFee: bill.lateFee,
            pending: bill.pending,
            ...billPayUri(upi, bill),
            claim: latest ? toClaim(latest) : null,
          };
        }),
      };
    },
  );

  // The Pay screen for one bill: how to pay the society, and this bill's amount, QR and latest
  // screenshot. QR_NOT_SET_UP when the society can't take QR payments yet; NOTHING_PENDING when the
  // bill is paid (or isn't this flat's).
  app.get(
    '/flats/:flatId/bills/:billId/pay',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams.extend({ billId: z.uuid() }),
        response: { 200: billPay },
      },
    },
    async request => {
      const { flatId, billId } = request.params;
      const caller = await callerIn(db, residentOf(request).id, flatId);
      const [{ row, upi, bill }, claims] = await Promise.all([
        payableBill(db, caller.societyId, flatId, billId),
        selectClaims(db)
          .where('c.flatId', '=', flatId)
          .where('c.billId', '=', billId)
          .where(eb =>
            eb.or([
              eb('c.status', '=', 'waiting'),
              eb(
                'c.decidedAt',
                '>',
                new Date(Date.now() - SHOW_DECIDED_DAYS * 86_400_000),
              ),
            ]),
          )
          .orderBy('c.createdAt', 'desc')
          .limit(1)
          .execute(),
      ]);
      const latest = claims[0];
      return {
        manual: { upiId: upi.upiId, payeeName: upi.payeeName, note: row.note },
        bill: {
          id: bill.id,
          ref: bill.ref,
          periodStart: bill.periodStart,
          dueDate: bill.dueDate,
          amount: bill.amount,
          lateFee: bill.lateFee,
          pending: bill.pending,
          ...billPayUri(upi, bill),
          claim: latest ? toClaim(latest) : null,
        },
      };
    },
  );

  // iPhone only: the UPI apps we support, so the phone knows which to look for. The phone can only
  // look for schemes its Info.plist declares (LSApplicationQueriesSchemes), so adding an app here
  // needs no app release as long as its scheme is already declared there.
  app.get(
    '/payment-apps',
    {
      onRequest: requireResident,
      schema: {
        response: {
          200: z.object({
            apps: z.array(appLink.omit({ url: true })),
          }),
        },
      },
    },
    request => {
      requireIosClient(request);
      return { apps: iosAppList() };
    },
  );

  // iPhone only: the bill's payment as a link for each UPI app the phone says it has (`apps`, a
  // comma-separated list of app ids; the phone finds them with canOpenURL). The backend owns the
  // list of supported apps and their link formats; ids it doesn't know are ignored, so the answer
  // can be empty (the app then opens the plain payment link). Android and browsers get FORBIDDEN.
  app.get(
    '/flats/:flatId/bills/:billId/pay-apps',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams.extend({ billId: z.uuid() }),
        querystring: z.object({
          apps: z
            .string()
            .min(1)
            .max(100)
            .transform(value => value.split(',').filter(Boolean).slice(0, 10)),
        }),
        response: { 200: z.object({ appLinks: z.array(appLink) }) },
      },
    },
    async request => {
      requireIosClient(request);
      const { flatId, billId } = request.params;
      const caller = await callerIn(db, residentOf(request).id, flatId);
      const { upi, bill } = await payableBill(
        db,
        caller.societyId,
        flatId,
        billId,
      );
      return {
        appLinks: iosAppLinks(billPayUri(upi, bill).payUri, request.query.apps),
      };
    },
  );

  // A signed link to upload the screenshot (a JPEG made smaller on the phone) before sending it.
  app.post(
    '/flats/:flatId/payment-screenshots',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        body: photoUploadBody,
        response: {
          200: z.object({ uploadUrl: z.string(), screenshotKey: z.string() }),
        },
      },
    },
    async request => {
      const { flatId } = request.params;
      const caller = await callerIn(db, residentOf(request).id, flatId);
      if (!storage) {
        throw new Error('File storage (R2) is not configured');
      }
      const { uploadUrl, key } = await storage.uploadLink(
        `payment-screenshots/${caller.societyId}/${flatId}`,
        'image/jpeg',
        request.body.size,
      );
      return { uploadUrl, screenshotKey: key };
    },
  );

  // "I paid" for one bill: the amount, the day, the UPI reference number and the screenshot. One
  // waiting claim per bill; a retry with the same clientId returns the first one.
  app.post(
    '/flats/:flatId/payment-claims',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        body: claimBody,
        response: { 200: claimSchema, 201: claimSchema },
      },
    },
    async (request, reply) => {
      const { flatId } = request.params;
      const userId = residentOf(request).id;
      const body = request.body;
      const caller = await callerIn(db, userId, flatId);
      const repeat = await selectClaims(db)
        .where('c.submittedByUserId', '=', userId)
        .where('c.clientId', '=', body.clientId)
        .executeTakeFirst();
      if (repeat) {
        return reply.status(200).send(toClaim(repeat));
      }
      const fields = [
        ...(body.paidOn > today() ||
        body.paidOn < addDays(today(), -PAID_ON_DAYS)
          ? ['paidOn']
          : []),
        ...(body.screenshotKey.startsWith(
          `payment-screenshots/${caller.societyId}/${flatId}/`,
        )
          ? []
          : ['screenshotKey']),
      ];
      if (fields.length > 0) {
        throw new AppError('VALIDATION_FAILED', { fields });
      }
      const [settings, fingerprint] = await Promise.all([
        paymentSettings(db, caller.societyId),
        screenshotFingerprint(storage, body.screenshotKey),
      ]);
      if (settings.row?.mode !== 'manual' || !settings.manualReady) {
        throw new AppError('QR_NOT_SET_UP');
      }
      if (fingerprint === 'missing' || fingerprint === 'not_jpeg') {
        throw new AppError('VALIDATION_FAILED', { fields: ['screenshotKey'] });
      }
      const id = await db
        .transaction()
        .execute(async trx => {
          await lockFlat(trx, flatId);
          const [waiting, used, bills] = await Promise.all([
            trx
              .selectFrom('paymentClaims')
              .select('id')
              .where('billId', '=', body.billId)
              .where('status', '=', 'waiting')
              .executeTakeFirst(),
            // Already paid with this number: an approved screenshot, or a payment the office
            // entered with it.
            trx
              .selectFrom('payments')
              .select('id')
              .where('societyId', '=', caller.societyId)
              .where('utr', '=', body.utr)
              .where('status', 'in', ['paid', 'reversed'])
              .executeTakeFirst(),
            openBills(trx, [flatId]),
          ]);
          const bill = bills.find(b => b.id === body.billId);
          if (waiting) {
            throw new AppError('CLAIM_WAITING');
          }
          if (used) {
            throw new AppError('UTR_USED');
          }
          if (!bill || bill.pending === 0) {
            throw new AppError('NOTHING_PENDING');
          }
          if (body.amount > bill.pending) {
            throw new AppError('AMOUNT_TOO_HIGH');
          }
          const row = await trx
            .insertInto('paymentClaims')
            .values({
              societyId: caller.societyId,
              flatId,
              billId: body.billId,
              submittedByUserId: userId,
              amount: body.amount,
              paidOn: body.paidOn,
              utr: body.utr,
              screenshotKey: body.screenshotKey,
              screenshotHash: fingerprint?.hash ?? null,
              clientId: body.clientId,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          return row.id;
        })
        .catch((error: unknown) => {
          throw isUniqueViolation(error)
            ? new AppError('CLAIM_WAITING')
            : error;
        });
      return reply
        .status(201)
        .send(
          toClaim(
            await selectClaims(db)
              .where('c.id', '=', id)
              .executeTakeFirstOrThrow(),
          ),
        );
    },
  );

  return Promise.resolve();
};
