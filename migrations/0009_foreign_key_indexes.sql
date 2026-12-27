-- Indexes on foreign keys of tables that grow. Without them a lookup by the key, or deleting the
-- row it points to (a member removed, an account deleted, a pass cancelled), scans the whole table.
-- Partial where the key is often null.

CREATE INDEX payments_bill_idx ON payments (bill_id) WHERE bill_id IS NOT NULL;
CREATE INDEX payments_booking_idx ON payments (booking_id) WHERE booking_id IS NOT NULL;
CREATE INDEX payments_user_idx ON payments (user_id) WHERE user_id IS NOT NULL;

CREATE INDEX gate_entries_decided_by_idx ON gate_entries (decided_by_member_id)
  WHERE decided_by_member_id IS NOT NULL;
CREATE INDEX gate_entries_created_by_idx ON gate_entries (created_by_user_id)
  WHERE created_by_user_id IS NOT NULL;
CREATE INDEX gate_entries_pass_idx ON gate_entries (pass_id) WHERE pass_id IS NOT NULL;
CREATE INDEX gate_passes_created_by_idx ON gate_passes (created_by_member_id)
  WHERE created_by_member_id IS NOT NULL;

CREATE INDEX vehicles_owner_idx ON vehicles (owner_member_id);
CREATE INDEX vehicles_added_by_idx ON vehicles (added_by_member_id)
  WHERE added_by_member_id IS NOT NULL;

CREATE INDEX bookings_member_idx ON bookings (member_id) WHERE member_id IS NOT NULL;

CREATE INDEX sos_events_member_idx ON sos_events (raised_by_member_id)
  WHERE raised_by_member_id IS NOT NULL;
CREATE INDEX sos_events_guard_idx ON sos_events (acknowledged_by_user_id)
  WHERE acknowledged_by_user_id IS NOT NULL;

-- The primary key (user_id, update_id) doesn't serve deleting an update.
CREATE INDEX update_reads_update_idx ON update_reads (update_id);

CREATE INDEX feedback_user_idx ON feedback (user_id) WHERE user_id IS NOT NULL;
