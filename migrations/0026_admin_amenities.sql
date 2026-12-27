-- Amenity state for the society admin: open for booking, closed, or under maintenance (optionally
-- until a date). `bookable` stays in step (true only while 'available') so the apps need no change.
ALTER TABLE amenities ADD COLUMN state text NOT NULL DEFAULT 'available'
  CHECK (state IN ('available', 'closed', 'maintenance'));
ALTER TABLE amenities ADD COLUMN maintenance_until date;
UPDATE amenities SET state = 'closed' WHERE NOT bookable;

-- A booking cancelled by the admin: who, and why (shown to the resident). `refund_fee` is what the
-- payment gateway charged to refund it, deducted from the amount paid; `refund` is what went back.
ALTER TABLE bookings ADD COLUMN cancelled_by_user_id uuid REFERENCES users (id);
ALTER TABLE bookings ADD COLUMN cancel_reason text CHECK (char_length(cancel_reason) <= 120);
ALTER TABLE bookings ADD COLUMN refund_fee integer CHECK (refund_fee >= 0);
CREATE INDEX bookings_cancelled_by_idx ON bookings (cancelled_by_user_id)
  WHERE cancelled_by_user_id IS NOT NULL;

-- The admin's bookings list: a society's bookings by day.
CREATE INDEX bookings_society_day_idx ON bookings (society_id, start_day, id);
