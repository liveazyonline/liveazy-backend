-- Maintenance payments in three ways: online (gateway), UPI QR with a screenshot the office checks,
-- and cash entered by the office. A payment can cover part of a bill or several bills: what it
-- pays is in payment_allocations (oldest bill first). Payments are never deleted.

-- How residents of a society pay. Only the QR way exists for now; 'gateway' comes later.
CREATE TABLE society_payment_settings (
  society_id uuid PRIMARY KEY REFERENCES societies (id) ON DELETE CASCADE,
  mode text NOT NULL DEFAULT 'manual' CHECK (mode IN ('manual', 'gateway')),
  qr_key text,
  upi_id text CHECK (char_length(upi_id) <= 100),
  payee_name text CHECK (char_length(payee_name) <= 100),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  updated_by_user_id uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER society_payment_settings_updated_at BEFORE UPDATE ON society_payment_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Running numbers per society (receipts).
CREATE TABLE society_counters (
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name IN ('receipt')),
  last integer NOT NULL,
  PRIMARY KEY (society_id, name)
);

-- Payments: cash and checked-QR rows have no gateway order.
ALTER TABLE payments
  ALTER COLUMN order_id DROP NOT NULL,
  ALTER COLUMN client_id DROP NOT NULL,
  ADD COLUMN mode text NOT NULL DEFAULT 'online' CHECK (mode IN ('online', 'upi_qr', 'cash')),
  -- The day the money was received (India).
  ADD COLUMN paid_on date,
  ADD COLUMN note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  -- Cash: who entered it. QR: who checked it.
  ADD COLUMN recorded_by_user_id uuid REFERENCES users (id),
  ADD COLUMN receipt_no integer,
  ADD COLUMN utr text,
  ADD CONSTRAINT payments_receipt_unique UNIQUE (society_id, receipt_no),
  ADD CONSTRAINT payments_offline_check CHECK (
    mode = 'online' OR (status = 'paid' AND paid_on IS NOT NULL AND recorded_by_user_id IS NOT NULL)
  );

UPDATE payments SET paid_on = (paid_at AT TIME ZONE 'Asia/Kolkata')::date WHERE paid_at IS NOT NULL;

-- Receipt numbers for maintenance payments already paid, in the order they were paid.
WITH numbered AS (
  SELECT id, row_number() OVER (PARTITION BY society_id ORDER BY paid_at, id) AS n
  FROM payments WHERE status = 'paid' AND booking_id IS NULL
)
UPDATE payments p SET receipt_no = numbered.n FROM numbered WHERE numbered.id = p.id;
INSERT INTO society_counters (society_id, name, last)
  SELECT society_id, 'receipt', max(receipt_no) FROM payments
  WHERE receipt_no IS NOT NULL GROUP BY society_id;

-- The newest payments of a flat and a society (the payment log).
CREATE INDEX payments_society_log_idx ON payments (society_id, paid_at DESC, id DESC)
  WHERE status = 'paid' AND booking_id IS NULL;

-- What each payment paid, bill by bill (late fee included). Worked out again from all of a flat's
-- payments whenever one is added or edited.
CREATE TABLE payment_allocations (
  payment_id uuid NOT NULL REFERENCES payments (id) ON DELETE CASCADE,
  bill_id uuid NOT NULL REFERENCES bills (id) ON DELETE CASCADE,
  amount integer NOT NULL CHECK (amount > 0),
  PRIMARY KEY (payment_id, bill_id)
);
CREATE INDEX payment_allocations_bill_idx ON payment_allocations (bill_id);

INSERT INTO payment_allocations (payment_id, bill_id, amount)
  SELECT id, bill_id, amount FROM payments WHERE status = 'paid' AND bill_id IS NOT NULL;

-- The late fee a bill ended with, fixed when it was paid in full.
ALTER TABLE bills ADD COLUMN late_fee_charged integer CHECK (late_fee_charged >= 0);
UPDATE bills b SET late_fee_charged = p.late_fee
  FROM payments p WHERE p.bill_id = b.id AND p.status = 'paid' AND b.paid_at IS NOT NULL;

-- Old values of a cash payment, kept each time it is edited.
CREATE TABLE payment_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments (id) ON DELETE CASCADE,
  amount integer NOT NULL,
  paid_on date NOT NULL,
  note text NOT NULL,
  edited_by_user_id uuid NOT NULL REFERENCES users (id),
  edited_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_edits_payment_idx ON payment_edits (payment_id, edited_at);

-- A resident's "I paid by UPI QR": screenshot and UPI reference number, checked by the office.
CREATE TABLE payment_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  submitted_by_user_id uuid NOT NULL REFERENCES users (id),
  amount integer NOT NULL CHECK (amount > 0),
  paid_on date NOT NULL,
  utr text NOT NULL CHECK (utr ~ '^[0-9]{12}$'),
  screenshot_key text NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'rejected')),
  reject_reason text CHECK (reject_reason IN ('not_received', 'amount_differs', 'unclear', 'already_used', 'other')),
  reject_note text CHECK (char_length(reject_note) <= 200),
  decided_by_user_id uuid REFERENCES users (id),
  decided_at timestamptz,
  payment_id uuid REFERENCES payments (id),
  client_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  UNIQUE (submitted_by_user_id, client_id),
  CHECK ((status = 'waiting') = (decided_at IS NULL)),
  CHECK ((status = 'approved') = (payment_id IS NOT NULL)),
  CHECK ((status = 'rejected') = (reject_reason IS NOT NULL))
);
CREATE TRIGGER payment_claims_updated_at BEFORE UPDATE ON payment_claims
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- One waiting claim per flat; a UPI reference number is approved once per society.
CREATE UNIQUE INDEX payment_claims_one_waiting_idx ON payment_claims (flat_id) WHERE status = 'waiting';
CREATE UNIQUE INDEX payment_claims_utr_approved_idx ON payment_claims (society_id, utr) WHERE status = 'approved';
CREATE INDEX payment_claims_utr_idx ON payment_claims (society_id, utr);
CREATE INDEX payment_claims_list_idx ON payment_claims (society_id, status, created_at, id);
CREATE INDEX payment_claims_flat_idx ON payment_claims (flat_id, created_at DESC);

-- When a flat was last reminded about its dues (at most once a day).
CREATE TABLE due_reminders (
  flat_id uuid PRIMARY KEY REFERENCES flats (id) ON DELETE CASCADE,
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  reminded_at timestamptz NOT NULL,
  reminded_by_user_id uuid NOT NULL REFERENCES users (id)
);
