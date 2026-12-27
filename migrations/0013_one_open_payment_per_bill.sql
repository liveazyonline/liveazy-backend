-- One open (pending) payment per bill: a second "Pay" tap, or a second family member, reuses it
-- instead of opening another order. Older duplicates are closed first so the index can be built.

UPDATE payments p SET status = 'failed'
WHERE p.status = 'pending' AND p.bill_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM payments q
  WHERE q.bill_id = p.bill_id AND q.status = 'pending' AND (q.created_at, q.id) > (p.created_at, p.id)
);

CREATE UNIQUE INDEX payments_one_pending_per_bill_idx ON payments (bill_id)
  WHERE status = 'pending' AND bill_id IS NOT NULL;
