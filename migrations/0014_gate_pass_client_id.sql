-- A retried "create gate pass" returns the first pass instead of making a second one.
-- Older passes have no clientId (NULLs never clash).

ALTER TABLE gate_passes ADD COLUMN client_id text;
CREATE UNIQUE INDEX gate_passes_client_idx ON gate_passes (created_by_member_id, client_id)
  WHERE client_id IS NOT NULL;

-- "Current" passes (not used, not over) listed by start day for the Visitors tab.
CREATE INDEX gate_passes_flat_current_idx ON gate_passes (flat_id, start_day, id)
  WHERE used_at IS NULL;
-- Everything else, newest first by end day.
CREATE INDEX gate_passes_flat_end_idx ON gate_passes (flat_id, end_day DESC, id DESC);
