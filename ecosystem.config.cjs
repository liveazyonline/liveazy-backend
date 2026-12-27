// PM2 (production): one API process per core given to Node. On the 4-core / 8 GB box: 2 here,
// the other 2 cores for Postgres (pin them: see README → Production).
//   pnpm build && pm2 start ecosystem.config.cjs --env production
module.exports = {
  apps: [
    {
      name: 'liveazy-api',
      script: 'dist/server.js',
      node_args:
        '--env-file-if-exists=.env --enable-source-maps --max-old-space-size=512',
      instances: 2,
      exec_mode: 'cluster',
      max_memory_restart: '600M',
      // close-with-grace in server.ts finishes in-flight requests within 10 s.
      kill_timeout: 12000,
      env_production: { NODE_ENV: 'production' },
    },
  ],
};
