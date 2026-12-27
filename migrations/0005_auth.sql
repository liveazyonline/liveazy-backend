-- Sign-in: one-time codes and sessions, for both apps.

-- A 6-digit code sent to a phone. Only an HMAC of the code is stored. A new request replaces the
-- previous code (expires it); a code is used once.
CREATE TABLE otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app text NOT NULL CHECK (app IN ('resident', 'guard')),
  phone e164 NOT NULL,
  code_hash text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'sms')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  ip inet,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- The latest code for a number, and the per-number hourly limit.
CREATE INDEX otp_challenges_phone_idx ON otp_challenges (app, phone, created_at DESC);

-- A signed-in app. The client holds an opaque random token; only its SHA-256 is stored, so a leaked
-- database can't be used to sign in. Exactly one of user_id / guard_id, matching the app.
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app text NOT NULL CHECK (app IN ('resident', 'guard')),
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  guard_id uuid REFERENCES guards (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  ip inet,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (
    (app = 'resident' AND user_id IS NOT NULL AND guard_id IS NULL)
    OR (app = 'guard' AND guard_id IS NOT NULL AND user_id IS NULL)
  )
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_guard_idx ON sessions (guard_id) WHERE revoked_at IS NULL;
