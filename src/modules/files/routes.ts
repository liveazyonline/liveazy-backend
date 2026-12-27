import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { AppError } from '../../lib/errors.js';
import { fileParams, fileQuery } from './schemas.js';

// Signed, short-lived links to uploaded photos (lib/files.ts). The signature is the access check:
// the link works only for an hour and only for that file.
export const fileRoutes: FastifyPluginAsyncZod = app => {
  app.get(
    '/files/:folder/:name',
    {
      schema: {
        params: fileParams,
        querystring: fileQuery,
      },
    },
    async (request, reply) => {
      const key = `${request.params.folder}/${request.params.name}`;
      const { exp, sig } = request.query;
      const file = app.files.verify(key, exp, sig)
        ? await app.files.read(key)
        : null;
      if (!file) {
        throw new AppError('NOT_FOUND');
      }
      return reply
        .type('image/jpeg')
        .header('cache-control', 'private, max-age=3600')
        .send(file);
    },
  );
  return Promise.resolve();
};
