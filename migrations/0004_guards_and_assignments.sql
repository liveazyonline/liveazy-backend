-- Security guards and the societies they're posted at.

-- Global (no society_id): agency guards work at several societies. Added by a society admin or
-- their security agency; there is no self sign-up.
CREATE TABLE guards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  phone e164 NOT NULL UNIQUE,
  -- The security agency, when the guard comes through one (agencies table comes later).
  agency_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER guards_updated_at BEFORE UPDATE ON guards
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- A guard assigned to a society. Ended assignments are kept (ended_at) for the record.
CREATE TABLE guard_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  guard_id uuid NOT NULL REFERENCES guards (id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, society_id),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE TRIGGER guard_assignments_updated_at BEFORE UPDATE ON guard_assignments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- At most one current assignment per guard per society.
CREATE UNIQUE INDEX guard_assignments_current_unique
  ON guard_assignments (guard_id, society_id) WHERE ended_at IS NULL;
CREATE INDEX guard_assignments_society_current_idx
  ON guard_assignments (society_id) WHERE ended_at IS NULL;
