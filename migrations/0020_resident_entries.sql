-- Resident passes: a code may be scanned again for a few seconds after it worked (last_used_at),
-- and every resident walking in is recorded (resident_entries). Kept apart from gate_entries so
-- they never appear in the visitor lists.

ALTER TABLE resident_passes ADD COLUMN last_used_at timestamptz;

CREATE TABLE resident_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  member_id uuid NOT NULL REFERENCES memberships (id) ON DELETE RESTRICT,
  guard_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  client_id text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 64),
  entered_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  UNIQUE (society_id, client_id)
);
CREATE INDEX resident_entries_society_idx ON resident_entries (society_id, entered_at DESC, id DESC);
CREATE INDEX resident_entries_member_idx ON resident_entries (member_id, entered_at DESC);
CREATE INDEX resident_entries_guard_idx ON resident_entries (guard_user_id) WHERE guard_user_id IS NOT NULL;
