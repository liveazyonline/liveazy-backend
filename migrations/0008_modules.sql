-- Everything after sign-in: visitors and gate passes, resident passes, vehicles, dues, amenities,
-- updates, SOS, emergency contacts, devices and feedback. Society data carries society_id, kept
-- equal to its flat's society by composite foreign keys.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- A visitor the resident invites ahead (gate pass): a QR token, or a 6-digit code typed at the gate.
-- Valid on every day of [start_day, end_day] between from_minute and to_minute (to exclusive,
-- 1440 = end of day). Single use: admitting it sets used_at.
CREATE TABLE gate_passes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  created_by_member_id uuid REFERENCES memberships (id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  phone e164,
  kind text NOT NULL CHECK (kind IN ('guest', 'delivery', 'cab', 'service')),
  start_day date NOT NULL,
  end_day date NOT NULL,
  from_minute smallint NOT NULL CHECK (from_minute BETWEEN 0 AND 1439),
  to_minute smallint NOT NULL CHECK (to_minute BETWEEN 1 AND 1440),
  qr_token text NOT NULL UNIQUE,
  code char(6) NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  CHECK (end_day >= start_day),
  CHECK (to_minute > from_minute)
);
CREATE TRIGGER gate_passes_updated_at BEFORE UPDATE ON gate_passes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX gate_passes_flat_idx ON gate_passes (flat_id, created_at DESC, id DESC);
-- Codes are looked up among the society's unused passes.
CREATE INDEX gate_passes_code_idx ON gate_passes (society_id, code) WHERE used_at IS NULL;

-- One record per visitor arrival, added by a guard. Waiting until a flat member decides; admitted
-- gate passes start approved. client_id makes the guard's retries safe.
CREATE TABLE gate_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('guest', 'delivery', 'cab', 'service')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  phone e164,
  -- Compact plate ("GJ01AB1234").
  vehicle text,
  photo_key text,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'denied')),
  decided_by_member_id uuid REFERENCES memberships (id) ON DELETE SET NULL,
  decided_at timestamptz,
  pass_id uuid REFERENCES gate_passes (id) ON DELETE SET NULL,
  created_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  client_id text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 64),
  arrived_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  UNIQUE (society_id, client_id)
);
CREATE TRIGGER gate_entries_updated_at BEFORE UPDATE ON gate_entries
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- Gate tab poll and log (by society), Visitors tab (by flat), waiting requests, plate checks.
CREATE INDEX gate_entries_society_idx ON gate_entries (society_id, arrived_at DESC, id DESC);
CREATE INDEX gate_entries_flat_idx ON gate_entries (flat_id, arrived_at DESC, id DESC);
CREATE INDEX gate_entries_waiting_idx ON gate_entries (flat_id) WHERE status = 'waiting';
CREATE INDEX gate_entries_vehicle_idx ON gate_entries (society_id, vehicle) WHERE vehicle IS NOT NULL;

-- The seed of a resident's rotating QR (TOTP), one per membership. resident_id is the public id
-- in the QR; the secret only ever goes to the member's own app. last_counter stops a code being
-- used twice.
CREATE TABLE resident_passes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL UNIQUE REFERENCES memberships (id) ON DELETE CASCADE,
  resident_id text NOT NULL UNIQUE,
  secret text NOT NULL,
  last_counter bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER resident_passes_updated_at BEFORE UPDATE ON resident_passes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- A resident's car or bike, owned by a member of the flat: removing the member removes it.
CREATE TABLE vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  owner_member_id uuid NOT NULL REFERENCES memberships (id) ON DELETE CASCADE,
  added_by_member_id uuid REFERENCES memberships (id) ON DELETE SET NULL,
  type text NOT NULL CHECK (type IN ('car', 'bike')),
  number text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  UNIQUE (society_id, number)
);
CREATE TRIGGER vehicles_updated_at BEFORE UPDATE ON vehicles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX vehicles_flat_idx ON vehicles (flat_id);

-- Monthly maintenance. Status (due / overdue / paid) and the late fee are worked out for today.
CREATE TABLE bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  due_date date NOT NULL,
  late_fee_from date NOT NULL,
  late_fee_per_day integer NOT NULL DEFAULT 0 CHECK (late_fee_per_day >= 0),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  UNIQUE (flat_id, period_start)
);
CREATE TRIGGER bills_updated_at BEFORE UPDATE ON bills
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Amenities and their bookings. Days of confirmed bookings never overlap (exclusion constraint);
-- a held booking keeps its days for a few minutes while the resident pays.
CREATE TABLE amenities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  name text NOT NULL,
  icon text NOT NULL,
  price_per_day integer NOT NULL DEFAULT 0 CHECK (price_per_day >= 0),
  details text NOT NULL DEFAULT '',
  bookable boolean NOT NULL DEFAULT true,
  open_hours text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, society_id)
);
CREATE TRIGGER amenities_updated_at BEFORE UPDATE ON amenities
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  amenity_id uuid NOT NULL,
  member_id uuid REFERENCES memberships (id) ON DELETE SET NULL,
  user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  start_day date NOT NULL,
  end_day date NOT NULL,
  amount integer NOT NULL,
  platform_fee integer NOT NULL,
  gst integer NOT NULL,
  total integer NOT NULL,
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'confirmed', 'cancelled')),
  hold_expires_at timestamptz,
  refund integer,
  client_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  FOREIGN KEY (amenity_id, society_id) REFERENCES amenities (id, society_id) ON DELETE CASCADE,
  UNIQUE (user_id, client_id),
  CHECK (end_day >= start_day),
  EXCLUDE USING gist (amenity_id WITH =, daterange(start_day, end_day, '[]') WITH &&)
    WHERE (status = 'confirmed')
);
CREATE TRIGGER bookings_updated_at BEFORE UPDATE ON bookings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX bookings_flat_idx ON bookings (flat_id, start_day DESC, id DESC);
CREATE INDEX bookings_amenity_idx ON bookings (amenity_id, start_day) WHERE status <> 'cancelled';

-- A payment through the gateway, for a bill or a booking. The gateway's confirmation is what marks
-- it paid, once.
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  bill_id uuid REFERENCES bills (id) ON DELETE SET NULL,
  booking_id uuid REFERENCES bookings (id) ON DELETE SET NULL,
  user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  amount integer NOT NULL CHECK (amount > 0),
  late_fee integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed')),
  gateway text NOT NULL,
  order_id text NOT NULL UNIQUE,
  gateway_ref text,
  method text CHECK (method IN ('UPI', 'Card', 'Net banking')),
  client_id text NOT NULL,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  UNIQUE (user_id, client_id)
);
CREATE TRIGGER payments_updated_at BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX payments_flat_paid_idx ON payments (flat_id, paid_at DESC, id DESC) WHERE status = 'paid';

-- Notices from the society. Read state is per user.
CREATE TABLE updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('notice', 'maintenance', 'alert', 'event')),
  title text NOT NULL,
  body text NOT NULL,
  pinned boolean NOT NULL DEFAULT false,
  posted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER updates_updated_at BEFORE UPDATE ON updates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX updates_society_idx ON updates (society_id, pinned DESC, posted_at DESC, id DESC);

CREATE TABLE update_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  update_id uuid NOT NULL REFERENCES updates (id) ON DELETE CASCADE,
  file_key text NOT NULL,
  position smallint NOT NULL DEFAULT 0
);
CREATE INDEX update_images_update_idx ON update_images (update_id, position);

CREATE TABLE update_reads (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  update_id uuid NOT NULL REFERENCES updates (id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, update_id)
);

-- An SOS a resident raises. Guards on duty acknowledge it ("On my way").
CREATE TABLE sos_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  raised_by_member_id uuid REFERENCES memberships (id) ON DELETE SET NULL,
  raised_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  kind text CHECK (kind IN ('medical', 'fire', 'intruder', 'other')),
  client_id text NOT NULL,
  raised_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  acknowledged_at timestamptz,
  cancelled_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  UNIQUE (raised_by_user_id, client_id)
);
CREATE TRIGGER sos_events_updated_at BEFORE UPDATE ON sos_events
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX sos_events_active_idx ON sos_events (society_id, raised_at DESC)
  WHERE cancelled_at IS NULL AND resolved_at IS NULL;

-- Personal (no society): alerted whichever flat an SOS comes from. Up to 3 per user.
CREATE TABLE emergency_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  phone e164 NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, phone)
);

-- An installed app that can get push notifications. One row per push token.
CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('resident', 'guard')),
  platform text NOT NULL CHECK (platform IN ('ios', 'android')),
  push_token text NOT NULL UNIQUE,
  language text NOT NULL CHECK (language IN ('en', 'hi', 'gu')),
  app_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER devices_updated_at BEFORE UPDATE ON devices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX devices_user_idx ON devices (user_id, app);

CREATE TABLE feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  app text NOT NULL CHECK (app IN ('resident', 'guard')),
  kind text NOT NULL CHECK (kind IN ('problem', 'idea', 'thanks')),
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 4000),
  app_version text,
  platform text,
  os_version text,
  device text,
  created_at timestamptz NOT NULL DEFAULT now()
);
