-- Indexes for the society admin's Overview: the newest billing period of a society, its unpaid
-- bills, and its latest payments.
CREATE INDEX bills_society_period_idx ON bills (society_id, period_start DESC);
CREATE INDEX bills_society_unpaid_idx ON bills (society_id, due_date) WHERE paid_at IS NULL;
CREATE INDEX payments_society_paid_idx ON payments (society_id, paid_at DESC, id DESC)
  WHERE status = 'paid';
