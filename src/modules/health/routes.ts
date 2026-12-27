import { sql } from 'kysely';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

// /health: the process is up (liveness). /ready: it can also reach the database (readiness), for
// the load balancer / process manager.
export const healthRoutes: FastifyPluginAsyncZod = app => {
  app.get('/health', { config: { rateLimit: false } }, () => ({
    status: 'ok',
  }));

  app.get(
    '/ready',
    { config: { rateLimit: false } },
    async (_request, reply) => {
      try {
        await sql`SELECT 1`.execute(app.db);
        return { status: 'ok' };
      } catch (error) {
        app.log.error({ err: error }, 'Readiness check failed');
        return reply.status(503).send({ status: 'unavailable' });
      }
    },
  );
  return Promise.resolve();
};
