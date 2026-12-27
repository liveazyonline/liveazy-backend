import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Env } from './config/env.js';
import { AppError } from './lib/errors.js';
import { createOtpSender } from './modules/auth/otp-sender.js';
import { authRoutes } from './modules/auth/routes.js';
import { createFileStore } from './lib/files.js';
import { createPaymentGateway } from './lib/payments.js';
import { createStorage } from './lib/storage.js';
import { createNotifier } from './lib/push.js';
import {
  accountRoutes,
  emergencyContactRoutes,
} from './modules/account/routes.js';
import { adminRoutes } from './modules/admin/routes.js';
import { amenityRoutes } from './modules/amenities/routes.js';
import { complaintRoutes } from './modules/complaints/routes.js';
import { duesRoutes } from './modules/dues/routes.js';
import { payRoutes } from './modules/dues/pay-routes.js';
import { fileRoutes } from './modules/files/routes.js';
import { gateRoutes } from './modules/gate/routes.js';
import { healthRoutes } from './modules/health/routes.js';
import { residentPassRoutes } from './modules/resident-pass/routes.js';
import { sosRoutes } from './modules/sos/routes.js';
import { noticeRoutes } from './modules/notices/routes.js';
import { vehicleRoutes } from './modules/vehicles/routes.js';
import { visitorRoutes } from './modules/visitors/routes.js';
import { createInviteSender } from './modules/households/invite-sender.js';
import { householdRoutes } from './modules/households/routes.js';
import { authPlugin } from './plugins/auth.js';
import { databasePlugin } from './plugins/database.js';
import { errorHandlerPlugin } from './plugins/error-handler.js';

// A request id the client may send, or one we make: echoed back as x-request-id and on every log
// line, so an app's error report can be matched to the server log.
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

// Every request should finish within this; slower ones are logged as warnings to look into.
const SLOW_REQUEST_MS = 300;

export async function buildApp(env: Env) {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
      ...(env.NODE_ENV === 'development' && {
        transport: {
          target: 'pino-pretty',
          options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
        },
      }),
    },
    trustProxy: env.TRUST_PROXY,
    // JSON bodies only; files go straight to storage (R2) through signed links, never through the API.
    bodyLimit: 256 * 1024,
    requestIdHeader: 'x-request-id',
    genReqId: request => {
      const incoming = request.headers['x-request-id'];
      return typeof incoming === 'string' && REQUEST_ID.test(incoming)
        ? incoming
        : randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.decorate('env', env);
  app.decorate('otpSender', createOtpSender(env, app.log));
  app.decorate('files', createFileStore(env));
  app.decorate('storage', createStorage(env));
  app.decorate('payments', createPaymentGateway(env));

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  app.addHook('onResponse', async (request, reply) => {
    if (reply.elapsedTime > SLOW_REQUEST_MS) {
      request.log.warn(
        {
          route: request.routeOptions.url,
          ms: Math.round(reply.elapsedTime),
        },
        'Slow request',
      );
    }
  });

  await app.register(errorHandlerPlugin);
  await app.register(helmet, { global: true });
  // The web dashboard runs in a browser on another address; only those addresses may call the API.
  if (env.ADMIN_WEB_ORIGINS.length > 0) {
    await app.register(cors, {
      origin: env.ADMIN_WEB_ORIGINS,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      maxAge: 600,
    });
  }
  await app.register(rateLimit, {
    // Per client IP and process. Generous: mobile networks in India put many people behind one IP.
    // Sign-in routes set a tighter limit of their own.
    max: env.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    errorResponseBuilder: (_request, context) =>
      new AppError('RATE_LIMITED', {
        retryAfterSeconds: Math.ceil(context.ttl / 1000),
      }),
  });
  await app.register(databasePlugin);
  await app.register(authPlugin);
  app.decorate('notifier', createNotifier(env, app.db, app.log));
  // Added after the database plugin, so it runs first on close: pushes finish before the pool goes.
  app.addHook('onClose', () => app.notifier.flush());

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(householdRoutes, {
    inviteSender: createInviteSender(env, app.log),
  });
  await app.register(visitorRoutes);
  await app.register(residentPassRoutes);
  await app.register(vehicleRoutes);
  await app.register(duesRoutes);
  await app.register(payRoutes);
  await app.register(amenityRoutes);
  await app.register(noticeRoutes);
  await app.register(sosRoutes);
  await app.register(complaintRoutes);
  await app.register(emergencyContactRoutes);
  await app.register(accountRoutes, { app: 'resident' });
  await app.register(adminRoutes, { prefix: '/admin' });
  await app.register(gateRoutes, { prefix: '/guard' });
  await app.register(accountRoutes, { app: 'guard', prefix: '/guard' });
  await app.register(fileRoutes);

  return app;
}
