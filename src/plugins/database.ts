import fp from 'fastify-plugin';
import { createDatabase } from '../db/database.js';

// One connection pool per process, closed when the server shuts down.
export const databasePlugin = fp(
  app => {
    const db = createDatabase(app.env);
    app.decorate('db', db);
    app.addHook('onClose', async () => {
      await db.destroy();
    });
    return Promise.resolve();
  },
  { name: 'database' },
);
