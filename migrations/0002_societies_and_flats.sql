-- Societies, their blocks and flats. Everything else in the system hangs off a society.

CREATE TABLE societies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  address text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER societies_updated_at BEFORE UPDATE ON societies
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Optional: societies without blocks have flats directly.
CREATE TABLE blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (society_id, name),
  -- Target for composite foreign keys, so a child row's society_id must match its block's.
  UNIQUE (id, society_id)
);
CREATE TRIGGER blocks_updated_at BEFORE UPDATE ON blocks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE flats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  block_id uuid,
  -- What people type and see, e.g. "A-1204".
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (society_id, label),
  UNIQUE (id, society_id),
  FOREIGN KEY (block_id, society_id) REFERENCES blocks (id, society_id)
);
CREATE TRIGGER flats_updated_at BEFORE UPDATE ON flats
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
