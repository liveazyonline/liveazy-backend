import { CamelCasePlugin, Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Env } from '../config/env.js';
import type { DB } from './schema.js';

export type Database = Kysely<DB>;

// Calendar days (DATE) stay 'YYYY-MM-DD' strings: as Date objects they'd shift with time zones.
// BIGINT counters stay strings (they can exceed JavaScript's safe integers).
pg.types.setTypeParser(pg.types.builtins.DATE, value => value);

export function createDatabase(env: Env): Database {
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    // Give up quickly when the database is unreachable, rather than hanging requests.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // Detects connections a firewall or load balancer dropped, instead of failing a request on one.
    keepAlive: true,
    // A runaway query can't hold a connection forever.
    statement_timeout: 10_000,
    application_name: 'liveazy-api',
  });
  return new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
    plugins: [new CamelCasePlugin()],
  });
}
