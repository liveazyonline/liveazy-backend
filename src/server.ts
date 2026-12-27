import closeWithGrace from 'close-with-grace';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';

let env;
try {
  env = loadEnv();
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}

const app = await buildApp(env);

// On SIGTERM / SIGINT (deploys, PM2 restarts): stop taking requests, let the in-flight ones finish
// (up to 10 s), close the database pool, exit.
closeWithGrace({ delay: 10_000 }, async ({ err, signal }) => {
  if (err) {
    app.log.error({ err }, 'Shutting down after an error');
  } else {
    app.log.info({ signal }, 'Shutting down');
  }
  await app.close();
});

await app.listen({ host: env.HOST, port: env.PORT });
