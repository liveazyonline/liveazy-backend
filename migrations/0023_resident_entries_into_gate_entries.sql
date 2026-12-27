-- One table for everyone who comes through the gate. A resident walking in is a gate_entries row
-- of type 'resident' (member_id set; no kind / name / photo / vehicle, always approved), so the
-- guard's Gate and Log read a single indexed list. Every visitor query filters type = 'visitor'.

ALTER TABLE gate_entries
  ADD COLUMN type text NOT NULL DEFAULT 'visitor' CHECK (type IN ('visitor', 'resident')),
  ADD COLUMN member_id uuid REFERENCES memberships (id) ON DELETE RESTRICT,
  ALTER COLUMN kind DROP NOT NULL,
  ALTER COLUMN name DROP NOT NULL;

ALTER TABLE gate_entries ADD CONSTRAINT gate_entries_type_fields CHECK (
  (type = 'visitor' AND kind IS NOT NULL AND name IS NOT NULL AND member_id IS NULL)
  OR (type = 'resident' AND member_id IS NOT NULL AND kind IS NULL AND name IS NULL
      AND status = 'approved')
);

INSERT INTO gate_entries
  (id, society_id, flat_id, type, member_id, status, created_by_user_id, client_id, arrived_at, created_at, updated_at)
SELECT id, society_id, flat_id, 'resident', member_id, 'approved', guard_user_id, client_id, entered_at, entered_at, entered_at
FROM resident_entries;

DROP TABLE resident_entries;

-- A member's own entries (foreign key on member_id).
CREATE INDEX gate_entries_member_idx ON gate_entries (member_id, arrived_at DESC) WHERE member_id IS NOT NULL;
