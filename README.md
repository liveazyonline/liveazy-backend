# LivEazy backend

The API behind the LivEazy resident app (`../liveazy-app`) and guard app (`../liveazy-guard-app`).
Residents use it to approve visitors, invite guests, pay maintenance, book amenities, read notices
and raise SOS alarms. Guards use it to log visitors, check passes and plates, and respond to SOS.

This README is the guide for new developers: how to run it, how the code is organised, the rules
every change follows, and step-by-step recipes for the common changes. The exact request and
response contract both apps follow is the "LivEazy Backend API Requirements" doc; the code
conventions are also in `CLAUDE.md`.

**Contents:** [Quick start](#quick-start) · [Tech stack](#tech-stack) ·
[Project structure](#project-structure) · [How a request is handled](#how-a-request-is-handled) ·
[Core concepts](#core-concepts) · [Database](#database) ·
[Modules and endpoints](#modules-and-endpoints) · [How to contribute](#how-to-contribute) ·
[Rules every change follows](#rules-every-change-follows) · [Performance](#performance) ·
[Trying it out](#trying-it-out) · [Load testing](#load-testing) · [Scripts](#scripts) ·
[Environment variables](#environment-variables) · [Production](#production) ·
[Not done yet](#not-done-yet)

## Quick start

You need Node 22 (`.nvmrc`), pnpm 11 and Postgres 16+. Locally Postgres is the `postgres` Docker
container (user and password `postgres`); on a Mac with Colima:
`colima start && docker start postgres`.

```sh
pnpm install
cp .env.example .env      # development defaults (DATABASE_URL → the local postgres container)
pnpm db:create            # create the `liveazy` database, if missing
pnpm db:migrate           # apply migrations/
pnpm db:seed              # sample society, flats, bills, amenities, notices, test accounts
pnpm dev                  # http://localhost:3000, restarts on change
```

Sign in from either app with **+91 95128 88760** and OTP **123456**. That number is a resident of
flat A-1204 at Sunrise Heights and a guard there (and at Green Valley Residency). Other numbers get
a random code, printed in the server log. To use the apps against your laptop, set
`EXPO_PUBLIC_API_URL=http://<laptop-ip>:3000` and `EXPO_PUBLIC_USE_MOCK_API=false` in the app.

## Tech stack

| Piece           | Choice                                        | Why                                                   |
| --------------- | --------------------------------------------- | ----------------------------------------------------- |
| Runtime         | Node 22, TypeScript (strict), ES modules      | Same language as the apps                             |
| HTTP framework  | Fastify 5                                     | Fast, schema-first, good plugin model                 |
| Validation      | zod 4 via `fastify-type-provider-zod`         | One schema gives validation, types and safe responses |
| Database        | Postgres 16+                                  | Constraints, exclusion constraints, partial indexes   |
| Queries         | Kysely (typed SQL builder, `CamelCasePlugin`) | Plain SQL, fully typed, no ORM magic                  |
| Migrations      | Plain `.sql` files + `scripts/migrate.ts`     | What runs is exactly what you read                    |
| Auth tokens     | JWT (HS256) with `jose`                       | Nothing stored on the server                          |
| Logging         | pino (Fastify's logger)                       | Fast, structured, request id on every line            |
| Process manager | PM2 (production)                              | Two processes, restarts, graceful shutdown            |

## Project structure

```
migrations/            SQL migrations, applied in order (0001 … 0009)
scripts/               db-create, migrate, seed-dev (console allowed here only)
docs/                  codebase guide (reading order), code-review checklist
src/
  server.ts            starts the server, graceful shutdown
  app.ts               builds the app: plugins, hooks, providers; every module is registered here
  config/env.ts        all environment variables, validated at startup
  db/
    database.ts        the connection pool (Kysely + pg)
    schema.ts          TypeScript types of every table (update after a migration)
  plugins/
    auth.ts            requireResident / requireGuard, residentOf / guardOf
    database.ts        one pool per process, closed on shutdown
    error-handler.ts   turns every error into { code, message } in the right language
  lib/                 shared, module-agnostic helpers
    access.ts          who may reach which flat / society (the security core)
    schemas.ts         zod pieces shared by modules (ids, paging, clientId…)
    errors.ts          every error code: HTTP status + message in en / hi / gu
    push.ts            notifications (background, never fail a request)
    push-text.ts       notification text in en / hi / gu
    payments.ts        payment gateway interface + mock
    storage.ts         file storage (R2): signed upload + view links for any file
    files.ts           notice images on disk (older; to move to storage.ts)
    cursor.ts          cursor pagination (a tampered cursor is a 400)
    sql.ts             containsPattern() for LIKE searches
    time.ts            India time: today(), minuteNow(), addDays()…
    totp.ts            rotating resident-pass codes
    phone.ts, vehicle-number.ts, pdf.ts, language.ts, crypto.ts
  modules/<module>/    one folder per feature
    routes.ts          the endpoints (a Fastify plugin)
    schemas.ts         every request / response shape of the module
    *.ts               the module's logic: business rules, workflows, shared queries
  types/fastify.d.ts   what app.db, app.notifier, request.account… are
```

Modules: `auth`, `households`, `visitors`, `gate` (guard app), `resident-pass`, `vehicles`, `dues`,
`payments` (settling), `amenities`, `notices`, `sos`, `account`, `files`, `health`.

## How a request is handled

```
request
  → rate limit (600 / min per IP; tighter on sign-in and pass checks)
  → onRequest: requireResident / requireGuard     verifies the JWT: user, role, app (401; 403 off its client)
  → zod validates params, querystring, body        (400 VALIDATION_FAILED with the bad fields)
  → handler
       access check   callerIn / memberOfSociety / guardAt   (404 / 403)
       queries        Kysely, in a transaction when more than one row is written
       notifier.send  queued, runs after the response
  → response serialised through its zod schema     (fields not in the schema never leave)
  → onResponse: logs "Slow request" if it took over 300 ms
errors anywhere → throw new AppError('CODE') → error handler → { code, message } in the user's language
```

## Core concepts

**Two apps, one API.** Resident routes live at the root (`/flats/...`), guard routes under
`/guard` (`/guard/societies/...`). A resident token never works on guard routes and the other way
round. Guards are normal `users` rows with `is_guard`, assigned to societies in
`guard_assignments`.

**Auth.** Sign-in is phone + OTP (WhatsApp / SMS). It returns an access token (JWT, 24 hours) and a
refresh token (JWT, 365 days, never renewed), both carrying `userId`, `role`, `app` and `exp`. Nothing about tokens is stored on the server. The apps
send `Authorization: Bearer <access>`; on a 401 they call `/auth/refresh` once and retry, and sign
out if that fails. Sign-out only deletes the tokens on the phone. A user with
`status = 'disabled'` gets `403 ACCOUNT_DISABLED` on its next request (every request looks the user up
by the token's `userId`). Code: `modules/auth`,
`plugins/auth.ts`. The auth module is finished; change it only with a clear reason.

**Who may see what** (`src/lib/access.ts`, `households/members.ts`):

| Caller   | Reaches                     | Check                                    | Fails with      |
| -------- | --------------------------- | ---------------------------------------- | --------------- |
| Resident | A flat's data               | `callerIn(db, userId, flatId)`           | 404 `NOT_FOUND` |
| Resident | A society's data (notices…) | `memberOfSociety(db, userId, societyId)` | 404 `NOT_FOUND` |
| Guard    | A society's gate data       | `guardAt(db, userId, societyId)`         | 403 `FORBIDDEN` |

Someone else's flat is 404, so an id reveals nothing. Every endpoint that takes an id runs one of
these checks. Roles inside a flat: owner, tenant, resident (rules in `households/members.ts`).

**Errors.** Throw `new AppError('CODE', details?)`. Each code has an HTTP status and a message in
English, Hindi and Gujarati in `src/lib/errors.ts`; the response is `{ code, message, ...details }`
with `message` in the `Accept-Language` language. The apps show `message` as is and branch on
`code`. Unexpected errors are logged and returned as `INTERNAL`.

**Time.** Timestamps are stored in UTC. All societies are in India, so days and clock times (pass
windows, booking days, due dates, "today") are `Asia/Kolkata`, through `src/lib/time.ts`. Calendar
days (`DATE`) stay `'YYYY-MM-DD'` strings, never `Date` objects.

**Idempotency.** Anything the apps may retry on a bad network (new gate entry, admit, SOS,
payment, booking) carries a `clientId`. A repeat with the same `clientId` returns the first result
instead of doing it twice. Visitor decisions accept the same answer twice from the same person.

**Pagination.** Lists that grow use cursors: `?limit=20&cursor=...` returns
`{ <items>, nextCursor }`. Queries fetch `limit + 1` rows ordered by a sort value then id
(descending); `page()` in `lib/cursor.ts` trims the extra row and makes the next cursor.

**Notifications.** `notifier.send(app, userIds, push)` queues a push and returns at once; the
response never waits for it, and a failed push never fails the request. `userIds` may be a promise
(e.g. `flatUserIds(db, flatId)`). Text is in each device's language (`lib/push-text.ts`). Devices
register with `POST /devices`. Pushes carry ids only; the app fetches details over the API.

**Providers.** Push, payments, file storage, WhatsApp / SMS and masked calls are interfaces with a
development stand-in, chosen by an env variable. Routes never call a provider's SDK directly.

| Provider                                  | Interface            | Development stand-in                                                            | Env               |
| ----------------------------------------- | -------------------- | ------------------------------------------------------------------------------- | ----------------- |
| Push                                      | `lib/push.ts`        | `log`: prints the push                                                          | `PUSH_PROVIDER`   |
| Payments                                  | `lib/payments.ts`    | `mock`: app confirms with `{ orderId, outcome, method }`; refused in production | `PAYMENT_GATEWAY` |
| OTP messages                              | `auth/otp-sender.ts` | `log`: prints the code; refused in production                                   | `OTP_PROVIDER`    |
| File storage (any upload)                 | `lib/storage.ts`     | none: no uploads, no file links (the apps' mocks keep files on the phone)       | `R2_*`            |
| Notice images (until moved to storage)    | `lib/files.ts`       | a folder, signed one-hour links                                                 | `FILES_DIR`       |
| Invites, emergency contacts, masked calls | in their modules     | logged                                                                          |                   |

**Payments.** The server always computes amounts. `POST /flats/{flatId}/bills/{id}/payments` (or a booking) opens a
gateway order; the app checks out and calls `POST /flats/{flatId}/payments/{id}/confirm`; the gateway also calls
`POST /payments/webhook`. Both go through `settlePayment()` (`modules/payments/settle.ts`), which
applies the result once: a second confirmation changes nothing.

## Database

Tables by migration:

| Migration                    | Tables / change                                                                                                                                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0001_helpers`               | `e164` phone domain, `set_updated_at()` trigger                                                                                                                                                                   |
| `0002_societies_and_flats`   | `societies`, `blocks`, `flats`                                                                                                                                                                                    |
| `0003_users_and_memberships` | `users`, `memberships` (a person in a flat, with role and household)                                                                                                                                              |
| `0004`–`0006`                | guard assignments, OTP challenges, JWT auth (guards become users)                                                                                                                                                 |
| `0007_households`            | one tenant household per flat; invites expire after 24 hours                                                                                                                                                      |
| `0008_modules`               | `gate_passes`, `gate_entries`, `resident_passes`, `vehicles`, `bills`, `amenities`, `bookings`, `payments`, `updates`, `update_images`, `update_reads`, `sos_events`, `emergency_contacts`, `devices`, `feedback` |
| `0009_foreign_key_indexes`   | indexes on foreign keys of growing tables                                                                                                                                                                         |

Each table in `0008_modules.sql` has a comment saying what it holds and its rules: read it first.

Database rules:

- Every table that belongs to a society has `society_id`, kept equal to its flat's society by
  composite foreign keys, and every query on society data filters by it.
- Phone columns use the `e164` domain; timestamps are `timestamptz`; tables have `created_at` /
  `updated_at` with the `set_updated_at()` trigger.
- Rules the database can enforce, it enforces: unique constraints, one tenant per flat, no two
  confirmed bookings of an amenity on the same day (an exclusion constraint).
- Kysely uses `CamelCasePlugin`: `flat_id` in SQL is `flatId` in TypeScript.

**Migrations** are forward-only. Each is a new file in `migrations/`, applied once and in order in
its own transaction, and recorded in `schema_migrations` with a checksum. Never edit an applied one
(the runner refuses); add a new one to fix it. A file starting with `-- migrate:no-transaction` runs
outside a transaction (needed for `CREATE INDEX CONCURRENTLY` on big production tables).

## Modules and endpoints

### Auth

| Endpoint                 | Notes                                                                                                                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/login`       | `{ phone, channel?, app }` → registered: code sent, `{ nextStep: 'OTP_CHALLENGE', registered: true, resendAfterSeconds }`; new resident: `{ nextStep: 'REGISTRATION', registered: false }`; guard app: `404 NOT_A_GUARD` for unknown numbers |
| `POST /auth/otp/request` | `{ phone, channel?, app }` → `{ resendAfterSeconds }`: resend, and sign-up after the name                                                                                                                                                    |
| `POST /auth/otp/verify`  | `{ phone, otp, app, signUp? }` → `{ accessToken, refreshToken, user }` (resident: flats, joins invited flats; guard: societies)                                                                                                              |
| `POST /auth/refresh`     | `{ refreshToken }` → `{ accessToken }` (the app comes from the token)                                                                                                                                                                        |
| `GET /me`, `PATCH /me`   | The signed-in app's profile (admin: name, phone, society); change name                                                                                                                                                                       |

`app` is `resident` or `guard` (the admin dashboard later) and is sent only to these sign-in routes;
tokens then carry `userId`, `role`, `app` and `exp`.
| Both | `GET /health`, `GET /ready` | Liveness; readiness (database reachable) |

### Households (resident app, Manage people)

| Endpoint                                                | Notes                                                                       |
| ------------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /flats/{flatId}/members`                           | Both households of a flat the caller belongs to                             |
| `POST /flats/{flatId}/members`                          | `{ name, phone, role: resident \| tenant }` → `201 member`; WhatsApp invite |
| `POST /flats/{flatId}/members/{memberId}/resend-invite` | Renews the 24-hour invite; at most once an hour                             |
| `DELETE /flats/{flatId}/members/{memberId}`             | Removing the tenant removes their whole household                           |
| `POST /invites/{id}/accept`                             | The invited person joins → their profile (with the flat)                    |
| `POST /invites/{id}/decline`                            | "Not me": invite closed, the inviter is told the number may be wrong        |

Owners manage their family and the tenant, tenants their own family, residents only view
(`403 NOT_ALLOWED`). Everyone added starts invited, account or not: open invites come back in
`GET /me` as `invites`, and nothing of the flat is visible until the person accepts. The inviter
gets a push on either answer.

### Everything else

| Module               | Endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `visitors`           | `GET /flats/{flatId}/visitors`, `GET /flats/{flatId}/visitor-requests`, `POST /flats/{flatId}/entries/{id}/decision`, `GET`/`POST /flats/{flatId}/passes`, `DELETE /flats/{flatId}/passes/{id}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `resident-pass`      | `GET /flats/{id}/resident-pass`, `POST …/resident-pass/reset`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `vehicles`           | `GET`/`POST /flats/{flatId}/vehicles`, `PATCH`/`DELETE /flats/{flatId}/vehicles/{id}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `dues`               | `GET /flats/{flatId}/bills/pending`, `POST /flats/{flatId}/bills/{id}/payments`, `POST /flats/{flatId}/payments/{id}/confirm`, `POST /payments/webhook`, `GET /flats/{flatId}/payments/{id}`, `GET /flats/{flatId}/payments`, `GET /flats/{flatId}/payments/{id}/receipt`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `amenities`          | `GET /societies/{societyId}/amenities`, `GET /societies/{societyId}/amenities/{id}/availability`, `POST …/amenities/{id}/quote`, `POST …/amenities/{id}/bookings`, `GET /flats/{flatId}/bookings`, `POST /flats/{flatId}/bookings/{id}/cancel`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `notices`            | `GET /flats/{flatId}/notices`, `GET /flats/{flatId}/notices/{id}`, `GET …/notices/unread-count`, `POST …/notices/{id}/read`, `POST …/notices/read-all`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `sos`                | `POST /flats/{flatId}/sos`, `GET /flats/{flatId}/sos/active`, `GET /flats/{flatId}/sos/{id}`, `POST /flats/{flatId}/sos/{id}/cancel`, `GET /societies/{societyId}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `complaints`         | Resident app, under `/flats/{flatId}`: `POST /complaint-photos` (signed upload link), `POST /complaints` (raise; `clientId` makes a retry safe), `GET /complaints` (latest activity first), `GET /complaints/{id}` (with the timeline), `POST /complaints/{id}/messages`, `/confirm` ("yes, it's fixed") and `/reopen`. Steps: sent → acknowledged → in_progress → resolved; the office moves them under `/admin`: `POST …/complaints/{id}/acknowledge` and `…/progress`, and `POST …/complaint-photos` for the optional proof photo of a resolved one (residents see it for 30 days)                                                                                                                                                                                                                                                                                    |
| `dues (office)`      | Society admin, under `/admin/societies/{id}`: `GET` / `PUT /settings/payments` and `POST /settings/payments/qr` (the society's UPI QR, UPI ID and name; the gateway can't be chosen yet), `GET /billing/claims?status=` and `POST /billing/claims/{id}/approve` / `reject` (residents' payment screenshots: approve records the amount received and makes a receipt), `GET /billing/dues` (one row per flat: current month plus older unpaid months), `POST /billing/dues/{flatId}/payments` (cash, at most what is pending), `POST /billing/dues/{flatId}/remind` and `/remind-all` (once a day per flat), `GET /billing/payments` and `PATCH /billing/payments/{id}` (the log; only cash can be edited, old values kept). Payments go to the oldest bill first (`payment_allocations`), worked out again on every change; receipts are numbered per society (`R-0001`) |
| `dues (pay by QR)`   | Resident: `GET /flats/{id}/pay` (how to pay, what is pending, the latest screenshot's state), `POST /flats/{id}/payment-screenshots` (upload link), `POST /flats/{id}/payment-claims` (amount, day, 12-digit UPI reference number, screenshot; one waiting per flat; 409 `UTR_USED`, `CLAIM_WAITING`, `AMOUNT_TOO_HIGH`, `QR_NOT_SET_UP`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `billing`            | Society admin, under `/admin/societies/{id}`: `GET` / `PUT /billing/rules` (maintenance for owner and tenant flats, bill day, due day, grace days, late fee per day with a cap or one-time; `null` until set) and `GET /billing/cycles/current` (the newest billed month: billed, collected, pending, late fees, next bill date). Bills are made by `pnpm bills:generate [YYYY-MM-DD]`, run once a day from the host's cron: every flat of each society whose bill day has come, tenant amount when the flat is let out; safe to run again. New rules only affect bills made afterwards                                                                                                                                                                                                                                                                                  |
| `overview`           | Society admin, under `/admin/societies/{id}`: `GET /dashboard/summary` (the Overview cards: collection of the newest billing period, pending dues, today's gate counts, open complaints, active SOS) and `GET /notifications` (the latest 30: SOS, complaints, overdue dues, new bookings, recent payments, structure requests; needs-action first). Read-only, built from the other modules' tables                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `structure-requests` | Society admin, under `/admin/societies/{id}`: `GET` and `POST /structure-requests` (add a block, or something else; 409 `BLOCK_TAKEN`, at most 20 waiting). The LivEazy team answers with `pnpm request:answer <id> done\|declined ["reply"]` and adds the blocks and flats themselves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `admin`              | `GET /admin/societies/{societyId}`: the society admin's dashboard (web); sign in with `app: 'admin'` (a browser, CORS from `ADMIN_WEB_ORIGINS`; refresh 30 days). The admin link is `admin_assignments` (one current admin per society); more routes follow per module                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `account`            | `POST /devices`, `DELETE /devices/{id}`, `POST /feedback`, `POST /me/test-notification`, `DELETE /me` (also under `/guard`), `/me/emergency-contacts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `gate` (guard)       | under `/guard/societies/{societyId}`: `entries` (`GET`: one paginated list of visitors and residents walking in, `?hours=` or `from`/`to`, `type`, `kind`, `status`, `search`, `limit`, `cursor` → `{ entries, nextCursor, serverTime }`; `POST`: create), `entries/{id}/exit`, `entries/{id}/call-flat`, `passes/check`, `passes/{id}/admit`, `vehicles/check`, `flats`, `visitor-photos`, `sos`, `sos/{id}/acknowledge`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `files`              | `GET /files/{folder}/{name}?exp&sig`: signed, one-hour links to notice images                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

The exact shapes of each endpoint are in its module's `schemas.ts`. The main flows:

- **Visitor at the gate:** guard `POST /guard/societies/{id}/entries` → the entry is saved as
  `waiting` and the flat is notified → a resident `POST /flats/{flatId}/entries/{id}/decision` → the guard is
  notified.
- **Gate pass:** resident `POST /flats/{id}/passes` (QR token + 6-digit code) → guard
  `POST .../passes/check` → `POST .../passes/{id}/admit` (single use, within its days and hours).
- **Resident pass:** `GET /flats/{id}/resident-pass`, `POST …/resident-pass/reset` gives a TOTP seed; the app shows a QR that
  changes every 30 s; the guard's check accepts each code once.
- **Paying a bill:** see Payments above. Late fees are computed from the due date (`dues/bills.ts`).
- **Booking an amenity:** the days are held for 10 minutes while the resident pays, then confirmed
  by the payment. Cancelled before the first day: refunded minus the gateway's refund charge (the same for the admin's cancel, which is allowed until the last day is over).

## How to contribute

### Adding an endpoint

1. **Shapes first.** Add the request and response schemas to the module's `schemas.ts`. Reuse
   `src/lib/schemas.ts` (`idParams`, `flatParams`, `societyParams`, `clientId`, `pageQuery`,
   `paged()`) and other modules' schemas instead of copying them.

   ```ts
   // modules/vehicles/schemas.ts
   export const vehicleNoteBody = z.object({
     note: z.string().trim().min(1).max(200),
   });
   export const vehicleNoteResponse = z.object({
     id: z.uuid(),
     note: z.string(),
   });
   ```

2. **The route** in the module's `routes.ts`. Never write a schema inline.

   ```ts
   app.post(
     '/vehicles/:id/note',
     {
       onRequest: requireResident,
       schema: {
         params: idParams,
         body: vehicleNoteBody,
         response: { 200: vehicleNoteResponse },
       },
     },
     async request => {
       const { id: userId } = residentOf(request);
       const vehicle = await db
         .selectFrom('vehicles')
         .select(['id', 'flatId'])
         .where('id', '=', request.params.id)
         .executeTakeFirst();
       if (!vehicle) {
         throw new AppError('NOT_FOUND');
       }
       await callerIn(db, userId, vehicle.flatId); // the access check, always
       // ... the work
       return { id: vehicle.id, note: request.body.note };
     },
   );
   ```

3. **A new module?** Create `src/modules/<name>/routes.ts` + `schemas.ts`, export a
   `FastifyPluginAsyncZod`, and register it in `src/app.ts` (guard routes with
   `{ prefix: '/guard' }`).
4. Add it to the endpoint tables in this README, and to the API requirements doc if the apps use it.
5. Run `pnpm check`, then try it with `curl` (see [Trying it out](#trying-it-out)).

### Changing the database

1. `pnpm db:migrate:new <name>` creates `migrations/NNNN_<name>.sql`. Write plain SQL, with a short
   comment on what each table or column is for.
2. Add an index for every new query pattern and every foreign key on a table that will grow.
3. `pnpm db:migrate`, then update the table types in `src/db/schema.ts`.
4. Add sample rows to `scripts/seed-dev.ts` if the apps need them.

### Adding an error

Add the code to `messages` (en / hi / gu, plain words, same wording as the apps) and to `statuses`
in `src/lib/errors.ts`, then `throw new AppError('YOUR_CODE')`. Tell the app developers the new code.

### Sending a notification

Add the text in three languages to `src/lib/push-text.ts` and a type to `PushType` in
`lib/push.ts`, then:

```ts
notifier.send('resident', flatUserIds(db, flatId), {
  type: 'visitor_arrived',
  data: { entryId: entry.id },
  text: pushText('visitorArrived', { name: entry.name }),
});
```

No `await`: it runs after the response.

### Adding a real provider

Implement the interface in the same file as the stand-in (`lib/push.ts`, `lib/payments.ts`,
`lib/files.ts`, `auth/otp-sender.ts`), add its name to the env enum in `src/config/env.ts` and its
keys to `.env.example`. No route changes.

## Rules every change follows

- **Schemas** live in the module's `schemas.ts`, never inline in a route. Every route has schemas
  for `params` / `querystring` / `body` and every success `response`.
- **Access check** on every endpoint that takes an id (`callerIn`, `memberOfSociety`, `guardAt`).
- **Errors** only through `AppError`; never build an error body by hand.
- **Transactions** for anything that writes more than one row; `pg_advisory_xact_lock` when two
  requests must not interleave (pass codes, amenity days).
- **Security:** store only hashes of secrets; never log tokens, codes or request bodies; guards
  never receive residents' phone numbers; validate everything at the edge with zod.
- **Config** only through `src/config/env.ts`; document every variable in `.env.example`.
- **Logging** with `request.log` / `app.log`, never `console` (only in `scripts/`).
- **Style:** `type` over `interface`, named exports, kebab-case file names, relative imports with
  `.js` extensions, a short comment at the top of each file saying what it is for. Prettier and
  ESLint decide formatting.
- **Where code goes:** a route reads its input, checks access, calls the module's logic and sends
  notifications. A business rule, a multi-step write (transaction, idempotency) or a query used
  twice goes in a logic file beside it (`gate/passes.ts`: `checkPass`, `admitPass`), taking plain
  values, never `request` / `reply`. A plain read stays in the route; no repository or service
  layers for their own sake.
- **No tests** for now; don't add test tooling unless asked.
- **Before every commit:** `pnpm check`. Reviews follow
  `docs/code-review-checklist.md`.

## Performance

Every request must finish within **300 ms**. Measured locally across 148 requests covering every
endpoint of both apps, the slowest took 65 ms and most took 4–20 ms. Anything over 300 ms is logged
as a `Slow request` warning with its route, so check the logs after a change.

How it stays fast:

- **Indexes:** every query is served by an index, including foreign keys of growing tables. Check a
  new query with `EXPLAIN ANALYZE` on realistic data.
- **Pagination:** no endpoint returns an unbounded list.
- **Nothing slow before the response:** pushes run in the background; provider calls (messages,
  calls) are never awaited in a route unless the result is needed.
- **Parallel queries:** independent queries run together with `Promise.all`. On list endpoints the
  access check runs beside the read; the data is returned only after the check passes. When a
  query in `Promise.all` could fail for a missing row, use `executeTakeFirst()` and check after, so
  the access error always wins.
- **Fewer round trips:** use `returning(...)` instead of reading back a row you just wrote; join
  instead of querying in a loop.
- **Connection pool:** 12 connections per process (`DATABASE_POOL_MAX`), keep-alive on, 10 s
  statement timeout.

## Load testing

```sh
pnpm loadtest           # about 7 minutes; --quick for a short run
```

Needs Docker with at least 4 CPUs (Colima: `colima start --cpu 4 --memory 4`). The runner builds
the API and starts it in a container pinned to one CPU core (`--cpus=1 --cpuset-cpus=0`), next to
the `postgres` container. autocannon runs in its own container on CPUs 2–3, so the load doesn't go
through Docker's port forwarding. A live dashboard opens at http://localhost:4400: requests per
second, p50 / p99 latency against the 300 ms budget, the API's CPU and memory.

1. **Phase 1:** every endpoint alone, 50 connections each: how many requests per second it serves.
2. **Phase 2:** the apps' realistic mix (guard polling, visitors, notices, bills…) with 10, 25, 50,
   100, 200 and 400 connections. The busiest step with p99 under 300 ms and no errors is what one
   core handles.

Results are saved to `loadtest/results/` (not committed). Sign-in and the guard's pass check have
strict rate limits of their own, so they're left out. The run deletes the rows it created.

Last result (Intel i5-8257U at 1.4 GHz, one core): **about 550 requests per second** with the
apps' mix, p99 42 ms at 10 connections and 238 ms at 50, zero errors at every level. The API's
core stays at ~94%, so the API itself is the limit, not Postgres. Single endpoints serve 270
(guard adds a visitor: row + notification) to 1,250 requests per second.

## Trying it out

```sh
# sign in as the test resident
curl -s localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"phone":"+919512888760","app":"resident"}'
curl -s localhost:3000/auth/otp/verify -H 'content-type: application/json' \
  -d '{"phone":"+919512888760","otp":"123456","app":"resident"}'
# → { accessToken, refreshToken, user: { flats: [{ id, ... }] } }

curl -s localhost:3000/flats/<flatId>/visitors -H "authorization: Bearer <accessToken>"
```

The guard app signs in the same way with `"app":"guard"`; its other routes are under `/guard`. Pushes and OTP codes appear
in the server log. `pnpm db:seed` restores the sample data after experiments.

## Scripts

| Script                         | What it does                                                     |
| ------------------------------ | ---------------------------------------------------------------- |
| `pnpm dev`                     | Run with reload (tsx watch)                                      |
| `pnpm build` / `pnpm start`    | Compile to `dist/` / run the compiled server                     |
| `pnpm check`                   | Typecheck + lint + format check: run before every commit         |
| `pnpm lint:fix`, `pnpm format` | Fix what can be fixed automatically                              |
| `pnpm db:create`               | Create the database named in `DATABASE_URL`, if it doesn't exist |
| `pnpm db:migrate`              | Apply pending migrations                                         |
| `pnpm db:migrate:status`       | Applied / pending / changed migrations                           |
| `pnpm db:migrate:new <name>`   | Create `migrations/NNNN_<name>.sql`                              |
| `pnpm db:seed`                 | Development data (refuses to run in production)                  |
| `pnpm loadtest`                | One-core load test with a live dashboard (see Load testing)      |

## Environment variables

All are read and validated in `src/config/env.ts`; `.env.example` documents each one.

| Variable                                                                 | Purpose                                                                      |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `NODE_ENV`, `HOST`, `PORT`, `LOG_LEVEL`                                  | Basics                                                                       |
| `TRUST_PROXY`                                                            | `true` behind a proxy, so rate limits see the client's IP                    |
| `DATABASE_URL`, `DATABASE_POOL_MAX`                                      | Postgres and connections per process                                         |
| `OTP_SECRET`, `OTP_PROVIDER`                                             | OTP hashing; how codes are sent                                              |
| `OTP_TEST_PHONES`, `OTP_TEST_CODE`                                       | Test / store-review numbers that accept a fixed code                         |
| `JWT_SECRET`, `ACCESS_TOKEN_TTL_MINUTES`, `REFRESH_TOKEN_TTL_DAYS`       | Token signing and lifetimes (changing the secret signs everyone out)         |
| `PUBLIC_URL`, `FILES_DIR`                                                | Where file links point; where notice images are kept                         |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Private Cloudflare R2 bucket for all uploaded files (required in production) |
| `PUSH_PROVIDER`, `PAYMENT_GATEWAY`                                       | Provider choice                                                              |

## Production

- `OTP_PROVIDER` must be a real WhatsApp / SMS provider and `PAYMENT_GATEWAY` a real gateway (the
  server refuses `log` / `mock` in production). `OTP_SECRET` and `JWT_SECRET` are fresh random
  values (`openssl rand -hex 32`); `TRUST_PROXY=true` behind a proxy.
- Run with PM2: `pnpm build && pm2 start ecosystem.config.cjs --env production` (2 processes;
  shutdown finishes in-flight requests and pending pushes).
- Postgres on the other 2 cores, pinned (`--cpuset-cpus` / `taskset`), tuned for 8 GB:
  `shared_buffers=2GB`, `effective_cache_size=5GB`, `work_mem=16MB`,
  `maintenance_work_mem=256MB`, `max_connections=50`, `random_page_cost=1.1`,
  `pg_stat_statements` on, `log_min_duration_statement=250ms`.
- Watch for `Slow request` warnings in the API logs and slow statements in Postgres's.
- Rate limits are per process and in memory for now; move them to Redis when there is more than
  one machine.

## Not done yet

- Real providers: payment gateway, push, WhatsApp / SMS, object storage (the guard app uploads visitor photos itself and sends their URL), masked calls.
- The admin side: creating bills, amenities, notices, flats and guard assignments.
- A timeout for visitors left waiting at the gate.
- Receipt PDFs in Hindi / Gujarati (needs an Indic font).
- Both apps still use sample data; they are being connected to these endpoints.
