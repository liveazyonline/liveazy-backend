# LivEazy backend: working guidelines

Node 22 + Fastify 5 + TypeScript (ESM, NodeNext) + Postgres 16+ + pnpm. Local database: the
existing `postgres` Docker container (user / password `postgres`), database `liveazy`; never create
another database server or container. Serves two apps:
`../liveazy-app` (residents) and `../liveazy-guard-app` (guards). Setup and scripts: `README.md`.
The API contract is the "LivEazy Backend API Requirements" doc: keep endpoints, shapes and error
codes in step with it and with the apps' `src/features/*/api/*.ts` types.

## Conventions

- **Structure by module**: `src/modules/<module>/` holds its routes, schemas and logic (e.g.
  `modules/auth`). Shared pieces live in `src/lib`, `src/plugins`, `src/db`, `src/config`.
- **Routes** are `FastifyPluginAsyncZod` plugins with zod schemas for `body` / `params` /
  `querystring` and every success `response`. Responses are serialised through the schema, so
  nothing unlisted leaks. Resident routes at the root, guard routes under `/guard`.
- **Schemas** live in the module's `schemas.ts`, never inline in a route; shared pieces (`idParams`,
  `flatParams`, `societyParams`, `clientId`, `pageQuery`, `paged()`, `gatewayBody`) in
  `src/lib/schemas.ts`. A module that needs another's shape imports its `schemas.ts`.
- **Performance**: every request finishes within 300 ms; slower ones are logged as `Slow request`
  warnings. Every query is served by an index (add one with the query, and on every foreign key of
  a table that grows); lists are paginated; nothing slow (pushes, messages) runs before the
  response. Run independent queries together with `Promise.all`, e.g. the access check beside the
  read on list endpoints (the result is only returned once the check passes).
- **Auth**: one set of sign-in routes for every app (`modules/auth/routes.ts`): only they take an
  `app` field; per-app rules (who may sign in, sign-up, role, profile, client) are in
  `modules/auth/apps.ts`. Tokens are JWTs (`tokens.ts`), never stored, carrying `userId`, `role`,
  `app` and `exp` (access 24 h, refresh 365 days, not renewed). Protected routes use `onRequest:
requireResident` / `requireGuard` / `requireSignedIn`, then `residentOf` / `guardOf` /
  `accountOf(request)`: app and role come from the verified token, and the user is looked up by its `userId` on every request
  (gone / no longer a guard: 401; turned off: 403 `ACCOUNT_DISABLED`). What a user may reach (flats, societies) always comes from the
  database. A token of one app never works on another's routes, and only from that app's client:
  resident / guard from the phone apps (no browser headers), admin (later) from a browser, else 403
  `FORBIDDEN`. Return 401 only for a missing / invalid / expired token (the apps refresh,
  then sign out) and 403 `ACCOUNT_DISABLED` for a turned-off account (the apps sign out at once).
- **Errors**: throw `new AppError('CODE', details?)`; never send error bodies by hand. Every code has
  a status and a message in en / hi / gu in `src/lib/errors.ts` (plain words, safe to show, same
  wording as the apps). The handler maps validation errors (`VALIDATION_FAILED`, `INVALID_PHONE`) and
  logs unexpected ones; clients only see `INTERNAL`.
- **Database**: Kysely with `CamelCasePlugin` (camelCase in TS, snake_case in SQL). Kysely is a
  typed query builder (it runs exactly the SQL it builds, no ORM layer). Complex or heavy queries
  (CTEs, window functions, bulk updates, reports, anything Kysely makes hard to read) are written
  as raw SQL with Kysely's `sql` template: parameters stay bound (never string-concatenated), and
  the result row gets an explicit type (`sql<Row>`). Every change is
  a new file in `migrations/` (`pnpm db:migrate:new`), forward-only, never editing an applied one;
  then update `src/db/schema.ts`. Every table that belongs to a society has `society_id`, kept equal
  to its flat's society by composite foreign keys (`UNIQUE (id, society_id)` targets); every query
  on society data filters by it. Only users (residents and guards), OTP challenges (and later emergency
  contacts, devices) are global. Phone columns use the `e164` domain; timestamps are `timestamptz`;
  tables get `created_at` / `updated_at` + the `set_updated_at()` trigger.
- **Time**: timestamps are stored in UTC. All societies are in India, so days and clock times
  (pass windows, booking days, due dates, "today" in lists) are `Asia/Kolkata`; there is no
  per-society time zone.
- **Transactions**: a process either completes or leaves nothing behind. Anything that writes more
  than once runs in one transaction; a check that guards a write (limits, cool-downs, "not used
  yet") runs in the same transaction with the row locked (`forUpdate`) or a
  `pg_advisory_xact_lock`, or is a condition on the write itself. A single statement is already
  atomic; plain reads need no transaction. External calls can't be rolled back: run them after
  the commit (pushes, messages), or inside the transaction when their failure must undo the writes
  (refunds). Gateway orders opened before a failed insert simply expire.
- **Security**: store only hashes of secrets (OTP codes: HMAC with `OTP_SECRET`, deleted once
  used); tokens are signed with `JWT_SECRET` and not stored. Never log tokens, codes (except the dev `log` OTP provider), or full request bodies.
  Guards never receive residents' phone numbers. Validate input at the edge with zod.
- **Config**: only through `src/config/env.ts` (validated at startup; unsafe production settings
  are refused). Document every variable in `.env.example`.
- **Access**: residents reach a flat through an active membership (`callerIn`, households) and a
  society through any (`memberOfSociety`); guards a society through a current assignment
  (`guardAt`), in `src/lib/access.ts`. Someone else's flat is `404`, a guard off duty `403`.
- **Providers** (push, payments, files, messages, calls) are interfaces in `src/lib` with a
  development stand-in; add a real one beside it, chosen by env. Never call a provider directly
  from a route. `notifier.send()` runs in the background (recipients may be a promise) and never
  fails or delays the request that caused it.
- **Files** (photos, images, documents) go through `lib/storage.ts` (`app.storage`, private R2):
  an endpoint returns `uploadLink(folder, type, size)`, the app PUTs the file straight to R2, then
  sends the `key`; the module checks the key is in its own folder, stores it, and responds with
  `viewUrl(key)`. The API never accepts file bytes. Add allowed types in `fileTypes`.
- **Paths name their flat or society**: an item of a flat or society is addressed under it
  (`/flats/{flatId}/sos/{id}`, `/societies/{societyId}/updates/{id}`, guard routes under
  `/guard/societies/{societyId}`), with `flatItemParams` / `societyItemParams`. The read filters by
  both ids and runs alongside the access check (`Promise.all`), so there's no read-then-check round
  trip and another flat's id never matches (404). Writes still wait for the access check. Only what
  belongs to the person, not a flat (devices, emergency contacts, invites, `/me`), takes a bare id.
- **Idempotency**: what the apps may retry (guard entries, admits, SOS, payments, bookings)
  carries a `clientId`, unique per sender; a repeat returns the first result.
- **Logging**: `request.log` / `app.log` (pino), never `console` (allowed only in `scripts/`).
- **Style**: `type` over `interface` (except module augmentation), relative imports with `.js`
  extensions, named exports, kebab-case file names. Prettier as in the apps.
- **Where code goes**: a route reads input, checks access, calls the module's logic and sends
  notifications. Business rules, multi-step writes and queries used twice live in the module's
  logic files (e.g. `gate/passes.ts`, `gate/entries.ts`) and take plain values, never `request` /
  `reply`. Plain reads stay in the route. No repository / service layers or DI containers for their
  own sake.
- **Tests**: not set up for now; don't add test tooling unless asked.
- Before finishing a change: `pnpm check`; review against
  `docs/code-review-checklist.md`.
