-- Residents pay each pending bill separately: a payment screenshot is for one bill, and approving
-- it pays that bill first. One waiting screenshot per bill (was: per flat). Older screenshots have
-- no bill.
ALTER TABLE payment_claims ADD COLUMN bill_id uuid REFERENCES bills (id) ON DELETE SET NULL;
DROP INDEX payment_claims_one_waiting_idx;
CREATE UNIQUE INDEX payment_claims_one_waiting_idx ON payment_claims (bill_id) WHERE status = 'waiting';
CREATE INDEX payment_claims_bill_idx ON payment_claims (bill_id, created_at DESC);
