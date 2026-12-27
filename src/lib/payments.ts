import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Env } from '../config/env.js';
import type { PaymentMethod } from '../db/schema.js';
import { AppError } from './errors.js';

// The payment gateway, behind one interface until one is chosen (Razorpay, Cashfree, PhonePe PG).
// The server creates an order for an amount it computed; the gateway's confirmation (webhook, or the
// app passing on the checkout result) is checked here before anything is marked paid.
export type GatewayOrder = { orderId: string; gateway: string; amount: number };

export type GatewayResult = {
  orderId: string;
  paid: boolean;
  gatewayRef: string | null;
  method: PaymentMethod | null;
};

export type PaymentGateway = {
  name: string;
  createOrder(amount: number): Promise<GatewayOrder>;
  // Checks the confirmation data (signature, amount) and says whether it's paid.
  verify(data: unknown): Promise<GatewayResult>;
  // What the gateway charges to refund a payment of this amount (rupees); deducted from the refund.
  refundFee(amount: number): number;
  refund(gatewayRef: string, amount: number): Promise<void>;
};

// Development only (refused in production): the app confirms with
// { orderId, outcome: 'success' | 'failed', method? } and nothing is charged.
const mockConfirmation = z.object({
  orderId: z.string(),
  outcome: z.enum(['success', 'failed']).default('success'),
  method: z.enum(['UPI', 'Card', 'Net banking']).default('UPI'),
});

function mockGateway(env: Env): PaymentGateway {
  return {
    name: 'mock',
    createOrder(amount) {
      return Promise.resolve({
        orderId: `mock_order_${randomBytes(9).toString('base64url')}`,
        gateway: 'mock',
        amount,
      });
    },
    verify(data) {
      const parsed = mockConfirmation.safeParse(data);
      if (!parsed.success) {
        return Promise.reject(new AppError('VALIDATION_FAILED'));
      }
      const { orderId, outcome, method } = parsed.data;
      return Promise.resolve({
        orderId,
        paid: outcome === 'success',
        gatewayRef: `mock_pay_${randomBytes(9).toString('base64url')}`,
        method,
      });
    },
    refundFee(amount) {
      return Math.round((amount * env.MOCK_REFUND_FEE_PERCENT) / 100);
    },
    refund() {
      return Promise.resolve();
    },
  };
}

export function createPaymentGateway(env: Env): PaymentGateway {
  const gateways: Record<Env['PAYMENT_GATEWAY'], () => PaymentGateway> = {
    mock: () => mockGateway(env),
  };
  return gateways[env.PAYMENT_GATEWAY]();
}
