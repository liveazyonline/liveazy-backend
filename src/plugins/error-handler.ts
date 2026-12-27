import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import fp from 'fastify-plugin';
import {
  AppError,
  errorMessage,
  statusOf,
  type ErrorCode,
} from '../lib/errors.js';
import { pickLanguage } from '../lib/language.js';

// Every error leaves the API as `{ code, message, …details }` with a matching status, in the
// request's language. Unexpected errors are logged in full and reach the client only as INTERNAL.
export const errorHandlerPlugin = fp(
  app => {
    app.setErrorHandler((error, request, reply) => {
      const language = pickLanguage(request.headers['accept-language']);
      const send = (
        code: ErrorCode,
        details?: Record<string, unknown>,
        status = statusOf(code),
      ) =>
        reply
          .status(status)
          .send({ code, message: errorMessage(code, language), ...details });

      if (error instanceof AppError) {
        return send(error.code, error.details);
      }

      if (hasZodFastifySchemaValidationErrors(error)) {
        // Phone and plate fields report their own code, so the app can show a specific message.
        const issues = error.validation.map(issue => ({
          field: issue.instancePath.replace(/^\//, '').replaceAll('/', '.'),
          message: issue.message,
        }));
        const own = (['INVALID_PHONE', 'INVALID_NUMBER'] as const).find(code =>
          issues.some(issue => issue.message === code),
        );
        return send(own ?? 'VALIDATION_FAILED', {
          fields: issues.map(issue => issue.field),
        });
      }

      const status =
        typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;
      if (status === 429) {
        return send('RATE_LIMITED');
      }
      // Fastify's own client errors (malformed JSON, wrong content type, body too large).
      if (status >= 400 && status < 500) {
        return send('VALIDATION_FAILED', undefined, status);
      }

      request.log.error({ err: error }, 'Unhandled error');
      return send('INTERNAL');
    });

    app.setNotFoundHandler((request, reply) => {
      const language = pickLanguage(request.headers['accept-language']);
      return reply.status(404).send({
        code: 'NOT_FOUND',
        message: errorMessage('NOT_FOUND', language),
      });
    });
    return Promise.resolve();
  },
  { name: 'error-handler' },
);
