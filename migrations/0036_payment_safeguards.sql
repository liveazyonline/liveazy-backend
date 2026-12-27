-- Safeguards against faked QR payments (see liveazy-webapp/docs/maintenance-payments-plan.md).

-- A payment taken back after it was recorded (a UPI dispute, a bounced transfer): it stops paying
-- its bills, which become unpaid again, and its receipt is cancelled. Kept, never deleted.
ALTER TABLE payments DROP CONSTRAINT payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('pending', 'paid', 'failed', 'reversed'));
ALTER TABLE payments DROP CONSTRAINT payments_offline_check;
ALTER TABLE payments ADD CONSTRAINT payments_offline_check CHECK (
  mode = 'online' OR (status IN ('paid', 'reversed') AND paid_on IS NOT NULL AND recorded_by_user_id IS NOT NULL)
);
ALTER TABLE payments
  ADD COLUMN reversed_at timestamptz,
  ADD COLUMN reversed_by_user_id uuid REFERENCES users (id),
  ADD COLUMN reverse_reason text CHECK (char_length(reverse_reason) <= 200),
  ADD CONSTRAINT payments_reversed_check CHECK (
    (status = 'reversed') = (reversed_at IS NOT NULL AND reversed_by_user_id IS NOT NULL AND reverse_reason IS NOT NULL)
  );

-- A UPI reference number pays once per society, however it was recorded (checked screenshot, or
-- entered by the office).
CREATE UNIQUE INDEX payments_utr_idx ON payments (society_id, utr)
  WHERE utr IS NOT NULL AND status IN ('paid', 'reversed');

-- A fingerprint (SHA-256) of each screenshot file, to spot the same picture sent again.
ALTER TABLE payment_claims ADD COLUMN screenshot_hash text CHECK (screenshot_hash ~ '^[0-9a-f]{64}$');
CREATE INDEX payment_claims_hash_idx ON payment_claims (society_id, screenshot_hash)
  WHERE screenshot_hash IS NOT NULL;
