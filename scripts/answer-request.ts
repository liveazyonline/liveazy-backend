// The LivEazy team answers a society's structure request (until there is a super-admin tool):
//   pnpm request:answer <request id> done|declined ["reply shown to the society"]
// This only records the answer. Adding the blocks and flats themselves is done separately.
import { Kysely, PostgresDialect, CamelCasePlugin, sql } from 'kysely';
import pg from 'pg';
import type { DB } from '../src/db/schema.js';

const [id, status, reply] = process.argv.slice(2);
if (!id || (status !== 'done' && status !== 'declined')) {
  console.error(
    'Usage: pnpm request:answer <request id> done|declined ["reply"]',
  );
  process.exit(1);
}
if ((reply ?? '').length > 300) {
  console.error('The reply can be at most 300 characters.');
  process.exit(1);
}
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is not set (copy .env.example to .env)');
  process.exit(1);
}

const db = new Kysely<DB>({
  dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }),
  plugins: [new CamelCasePlugin()],
});

try {
  // Only a request that is still waiting can be answered.
  const row = await db
    .updateTable('structureRequests')
    .set({
      status,
      response: reply === undefined || reply === '' ? null : reply,
      resolvedAt: sql<Date>`now()`,
    })
    .where('id', '=', id)
    .where('status', '=', 'sent')
    .returning(['id', 'societyId'])
    .executeTakeFirst();
  console.log(
    row
      ? `Request ${row.id} marked ${status}.`
      : 'No waiting request with that id.',
  );
  process.exitCode = row ? 0 : 1;
} finally {
  await db.destroy();
}
