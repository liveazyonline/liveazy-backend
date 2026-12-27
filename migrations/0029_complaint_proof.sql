-- The optional proof photo the office adds when it resolves a complaint. Residents can see it for
-- 30 days after it was added (the app then says it has expired).
ALTER TABLE complaint_events ADD COLUMN proof_key text;
