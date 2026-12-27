-- Billing rules: one row per society. Bills are made from them on the bill day each month
-- (pnpm bills:generate, run daily). Changing the rules only affects bills made afterwards.
CREATE TABLE billing_rules (
  society_id uuid PRIMARY KEY REFERENCES societies (id) ON DELETE CASCADE,
  maintenance_owner integer NOT NULL CHECK (maintenance_owner BETWEEN 1 AND 1000000),
  maintenance_tenant integer NOT NULL CHECK (maintenance_tenant BETWEEN 1 AND 1000000),
  -- Reserved until flats have a kind; not used for bills yet.
  maintenance_shop integer CHECK (maintenance_shop BETWEEN 1 AND 1000000),
  bill_day smallint NOT NULL CHECK (bill_day BETWEEN 1 AND 28),
  due_day smallint NOT NULL CHECK (due_day BETWEEN 1 AND 28),
  grace_days smallint NOT NULL CHECK (grace_days BETWEEN 0 AND 60),
  late_fee_type text NOT NULL CHECK (late_fee_type IN ('per_day', 'flat')),
  late_fee_amount integer NOT NULL CHECK (late_fee_amount BETWEEN 0 AND 100000),
  late_fee_cap integer CHECK (late_fee_cap BETWEEN 1 AND 1000000),
  -- The first month billed: set when the rules are first saved, never earlier than that day.
  start_period date NOT NULL CHECK (extract(day FROM start_period) = 1),
  updated_by_user_id uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER billing_rules_updated_at BEFORE UPDATE ON billing_rules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The late-fee rule is copied onto each bill. For 'flat', late_fee_per_day holds the one-time fee.
ALTER TABLE bills
  ADD COLUMN late_fee_type text NOT NULL DEFAULT 'per_day' CHECK (late_fee_type IN ('per_day', 'flat')),
  ADD COLUMN late_fee_cap integer CHECK (late_fee_cap > 0);
