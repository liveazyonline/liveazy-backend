// Makes this month's maintenance bills for every society whose bill day has come. Run it once a
// day from the host's cron (running it again the same day makes nothing new):
//   pnpm bills:generate [YYYY-MM-DD]   (the day defaults to today in India; a day is for testing)
import { Kysely, PostgresDialect, CamelCasePlugin } from 'kysely';
import pg from 'pg';
import type { DB } from '../src/db/schema.js';
import { generateAll } from '../src/modules/dues/generate.js';
import { today } from '../src/lib/time.js';

const day = process.argv[2] ?? today();
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  console.error('Usage: pnpm bills:generate [YYYY-MM-DD]');
  process.exit(1);
}
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is not set (copy .env.example to .env)');
  process.exit(1);
}
// Days stay 'YYYY-MM-DD' strings, as in the server.
pg.types.setTypeParser(pg.types.builtins.DATE, value => value);
const db = new Kysely<DB>({
  dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }),
  plugins: [new CamelCasePlugin()],
});

try {
  const results = await generateAll(db, day);
  for (const r of results) {
    console.log(
      r.error
        ? `${r.societyId}: failed: ${r.error}`
        : `${r.societyId}: ${r.made} bill(s) made`,
    );
  }
  console.log(`${day}: ${results.length} societies with billing rules.`);
  process.exitCode = results.some(r => r.error) ? 1 : 0;
} finally {
  await db.destroy();
}
