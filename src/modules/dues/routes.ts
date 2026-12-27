import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { decodeCursor, page } from '../../lib/cursor.js';
import { AppError } from '../../lib/errors.js';
import {
  flatParams,
  gatewayBody,
  flatItemParams,
  pageQuery,
} from '../../lib/schemas.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import { callerIn } from '../households/members.js';
import { receiptLabel } from './ledger.js';
import { sql } from 'kysely';
import { settlePayment } from '../payments/settle.js';
import {
  paymentFor,
  pendingBills,
  receiptPdf,
  startBillPayment,
  toPayment,
} from './payments.js';
import {
  orderSchema,
  paymentSchema,
  paymentsPage,
  pendingBillsResponse,
  startPaymentBody,
} from './schemas.js';

// Dues tab: the flat's pending maintenance bills, paying it through the gateway, past payments and
// their receipts. The payment rules are in payments.ts; settling in modules/payments.
export const duesRoutes: FastifyPluginAsyncZod = app => {
  const { db, payments: gateway, notifier } = app;

  // Everything still to pay, oldest due date first. Empty list: all paid.
  app.get(
    '/flats/:flatId/bills/pending',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        response: { 200: pendingBillsResponse },
      },
    },
    async request => {
      const { flatId } = request.params;
      const [, pending] = await Promise.all([
        callerIn(db, residentOf(request).id, flatId),
        pendingBills(db, flatId),
      ]);
      return pending;
    },
  );

  // Starts paying: a gateway order for today's total. A retry with the same clientId returns the
  // same order.
  app.post(
    '/flats/:flatId/bills/:id/payments',
    {
      onRequest: requireResident,
      schema: {
        params: flatItemParams,
        body: startPaymentBody,
        response: { 201: orderSchema },
      },
    },
    async (request, reply) => {
      const order = await startBillPayment(db, gateway, {
        userId: residentOf(request).id,
        flatId: request.params.flatId,
        billId: request.params.id,
        clientId: request.body.clientId,
      });
      return reply.status(201).send(order);
    },
  );

  // The app passes on the checkout result; the gateway's data is verified before anything is
  // marked paid. Bills and amenity bookings both settle here.
  app.post(
    '/flats/:flatId/payments/:id/confirm',
    {
      onRequest: requireResident,
      schema: {
        params: flatItemParams,
        body: gatewayBody,
        response: { 200: paymentSchema },
      },
    },
    async request => {
      const { id: userId } = residentOf(request);
      const payment = await paymentFor(
        db,
        userId,
        request.params.flatId,
        request.params.id,
      );
      const result = await gateway.verify(request.body);
      if (result.orderId !== payment.orderId) {
        throw new AppError('VALIDATION_FAILED', { fields: ['orderId'] });
      }
      await settlePayment({ db, gateway, notifier, log: request.log }, result);
      const settled = await paymentFor(db, userId, payment.flatId, payment.id);
      if (settled.status === 'failed') {
        throw new AppError('PAYMENT_FAILED');
      }
      return toPayment(settled);
    },
  );

  // The gateway's own notification: the source of truth. No sign-in; the gateway's signature is
  // what's checked.
  app.post(
    '/payments/webhook',
    { schema: { body: gatewayBody } },
    async (request, reply) => {
      const result = await gateway.verify(request.body);
      await settlePayment({ db, gateway, notifier, log: request.log }, result);
      return reply.status(204).send();
    },
  );

  // The app polls this until the payment is final.
  app.get(
    '/flats/:flatId/payments/:id',
    {
      onRequest: requireResident,
      schema: { params: flatItemParams, response: { 200: paymentSchema } },
    },
    async request =>
      toPayment(
        await paymentFor(
          db,
          residentOf(request).id,
          request.params.flatId,
          request.params.id,
        ),
      ),
  );

  // Paid history, newest first (one entry per payment, with its receipt).
  app.get(
    '/flats/:flatId/payments',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        querystring: pageQuery,
        response: { 200: paymentsPage },
      },
    },
    async request => {
      const { id: userId } = residentOf(request);
      const { flatId } = request.params;
      const { limit, cursor } = request.query;
      const after = decodeCursor(cursor);
      let query = db
        .selectFrom('payments as p')
        .leftJoin('users as u', 'u.id', 'p.userId')
        .select([
          'p.id',
          'p.amount',
          'p.lateFee',
          'p.paidAt',
          'p.method',
          'p.mode',
          'p.receiptNo',
          'p.userId',
          'u.name as paidByName',
        ])
        // The months it paid (one payment can cover part of a month, or several).
        .select(eb =>
          eb
            .selectFrom('paymentAllocations as a')
            .innerJoin('bills as b', 'b.id', 'a.billId')
            .select(sql<string>`min(b.period_start)`.as('start'))
            .whereRef('a.paymentId', '=', 'p.id')
            .as('periodStart'),
        )
        .select(eb =>
          eb
            .selectFrom('paymentAllocations as a')
            .innerJoin('bills as b', 'b.id', 'a.billId')
            .select(sql<string>`max(b.period_end)`.as('end'))
            .whereRef('a.paymentId', '=', 'p.id')
            .as('periodEnd'),
        )
        .where('p.flatId', '=', flatId)
        .where('p.status', '=', 'paid')
        .where('p.bookingId', 'is', null);
      if (after) {
        query = query.where(eb =>
          eb(
            eb.refTuple('p.paidAt', 'p.id'),
            '<',
            eb.tuple(new Date(after.at), after.id),
          ),
        );
      }
      const [, rows] = await Promise.all([
        callerIn(db, userId, flatId),
        query
          .orderBy('p.paidAt', 'desc')
          .orderBy('p.id', 'desc')
          .limit(limit + 1)
          .execute(),
      ]);
      const { items, nextCursor } = page(
        rows,
        limit,
        row => row.paidAt?.toISOString() ?? '',
      );
      return {
        payments: items.map(row => ({
          id: row.id,
          period: { start: row.periodStart ?? '', end: row.periodEnd ?? '' },
          amount: row.amount,
          lateFee: row.lateFee,
          paidAt: row.paidAt?.toISOString() ?? '',
          paidBy:
            row.userId === userId || !row.userId
              ? null
              : { id: row.userId, name: row.paidByName ?? '' },
          method: row.method,
          mode: row.mode,
          receiptNo: receiptLabel(row.receiptNo),
        })),
        nextCursor,
      };
    },
  );

  app.get(
    '/flats/:flatId/payments/:id/receipt',
    { onRequest: requireResident, schema: { params: flatItemParams } },
    async (request, reply) => {
      const payment = await paymentFor(
        db,
        residentOf(request).id,
        request.params.flatId,
        request.params.id,
      );
      const pdf = await receiptPdf(db, payment);
      return reply
        .type('application/pdf')
        .header(
          'content-disposition',
          `inline; filename="receipt-${payment.id.slice(0, 8)}.pdf"`,
        )
        .send(pdf);
    },
  );

  return Promise.resolve();
};
