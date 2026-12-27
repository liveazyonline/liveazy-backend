// Creates the database named in DATABASE_URL on its server, if it doesn't exist yet. Connects to
// the server's default `postgres` database to do it. Nothing else on the server is touched.
//   pnpm db:create
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set (copy .env.example to .env)');
  process.exit(1);
}
const target = new URL(url);
const name = decodeURIComponent(target.pathname.slice(1));
if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
  console.error(`Unexpected database name "${name}" in DATABASE_URL`);
  process.exit(1);
}
const admin = new URL(url);
admin.pathname = '/postgres';

const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
try {
  const { rowCount } = await client.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [name],
  );
  if (rowCount) {
    console.log(`Database "${name}" already exists.`);
  } else {
    await client.query(`CREATE DATABASE "${name}"`);
    console.log(`Created database "${name}".`);
  }
} finally {
  await client.end();
}
