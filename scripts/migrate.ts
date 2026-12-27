// Forward-only SQL migrations.
//
//   pnpm db:migrate              apply every pending migration, in order
//   pnpm db:migrate:status       list applied and pending migrations
//   pnpm db:migrate:new <name>   create migrations/NNNN_<name>.sql
//
// Each file in migrations/ runs once, in its own transaction, and is recorded in
// `schema_migrations` with a checksum. A file that changed after it was applied stops the run:
// never edit an applied migration, add a new one. A file whose first line is
// `-- migrate:no-transaction` runs outside a transaction (needed for CREATE INDEX CONCURRENTLY).
// An advisory lock keeps two deploys from migrating at the same time.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../migrations');
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;
// Any constant unique to this app; pg_advisory_lock takes a bigint.
const LOCK_KEY = 72_430_118;

type Migration = {
  version: string;
  name: string;
  file: string;
  sql: string;
  checksum: string;
};

async function loadMigrations(): Promise<Migration[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter(file =>
    file.endsWith('.sql'),
  );
  const migrations: Migration[] = [];
  for (const file of files.sort()) {
    const match = FILE_PATTERN.exec(file);
    if (!match?.[1] || !match[2]) {
      throw new Error(
        `Bad migration file name "${file}": expected NNNN_snake_case_name.sql`,
      );
    }
    const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
    migrations.push({
      version: match[1],
      name: match[2],
      file,
      sql,
      checksum: createHash('sha256').update(sql).digest('hex'),
    });
  }
  const versions = new Set<string>();
  for (const migration of migrations) {
    if (versions.has(migration.version)) {
      throw new Error(`Two migrations share version ${migration.version}`);
    }
    versions.add(migration.version);
  }
  return migrations;
}

function connect() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set (copy .env.example to .env)');
  }
  return new pg.Client({ connectionString });
}

async function ensureTable(client: pg.Client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      name text NOT NULL,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function appliedMigrations(client: pg.Client) {
  const { rows } = await client.query<{ version: string; checksum: string }>(
    'SELECT version, checksum FROM schema_migrations ORDER BY version',
  );
  return new Map(rows.map(row => [row.version, row.checksum]));
}

function checkUnchanged(migrations: Migration[], applied: Map<string, string>) {
  for (const migration of migrations) {
    const checksum = applied.get(migration.version);
    if (checksum !== undefined && checksum !== migration.checksum) {
      throw new Error(
        `${migration.file} changed after it was applied. Revert the edit and add a new migration instead.`,
      );
    }
  }
}

async function up() {
  const migrations = await loadMigrations();
  const client = connect();
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await ensureTable(client);
    const applied = await appliedMigrations(client);
    checkUnchanged(migrations, applied);

    const pending = migrations.filter(m => !applied.has(m.version));
    if (pending.length === 0) {
      console.log('Database is up to date.');
      return;
    }
    for (const migration of pending) {
      const transactional = !migration.sql.startsWith(
        '-- migrate:no-transaction',
      );
      const started = Date.now();
      try {
        if (transactional) {
          await client.query('BEGIN');
        }
        await client.query(migration.sql);
        await client.query(
          'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
          [migration.version, migration.name, migration.checksum],
        );
        if (transactional) {
          await client.query('COMMIT');
        }
      } catch (error) {
        if (transactional) {
          await client.query('ROLLBACK');
        }
        throw new Error(`${migration.file} failed: ${String(error)}`, {
          cause: error,
        });
      }
      console.log(`Applied ${migration.file} (${Date.now() - started} ms)`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    await client.end();
  }
}

async function status() {
  const migrations = await loadMigrations();
  const client = connect();
  await client.connect();
  try {
    await ensureTable(client);
    const applied = await appliedMigrations(client);
    for (const migration of migrations) {
      const checksum = applied.get(migration.version);
      const state =
        checksum === undefined
          ? 'pending'
          : checksum === migration.checksum
            ? 'applied'
            : 'CHANGED AFTER APPLY';
      console.log(`${state.padEnd(20)} ${migration.file}`);
    }
  } finally {
    await client.end();
  }
}

async function create(name: string | undefined) {
  if (!name || !/^[a-z0-9_]+$/.test(name)) {
    throw new Error(
      'usage: pnpm db:migrate:new <snake_case_name>, e.g. add_gate_entries',
    );
  }
  const migrations = await loadMigrations();
  const last = migrations.at(-1);
  const next = String(last ? Number(last.version) + 1 : 1).padStart(4, '0');
  const file = path.join(MIGRATIONS_DIR, `${next}_${name}.sql`);
  await writeFile(file, `-- ${name.replaceAll('_', ' ')}\n\n`, { flag: 'wx' });
  console.log(`Created ${path.relative(process.cwd(), file)}`);
}

const [command = 'up', argument] = process.argv.slice(2);
const commands: Record<string, () => Promise<void>> = {
  up,
  status,
  new: () => create(argument),
};
const run = commands[command];
if (!run) {
  console.error('usage: migrate.ts up | status | new <name>');
  process.exit(1);
}
run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
