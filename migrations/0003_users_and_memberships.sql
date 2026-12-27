-- Residents: one user per phone number, linked to flats through memberships.

-- Global (no society_id): one person can live in flats of several societies.
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  phone e164 NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- A person in a flat. A flat has the owner's household and, when let out, the tenant's. Invited
-- people have no user yet (user_id is null); the membership becomes active when someone signs in
-- with that phone number.
CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  phone e164 NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'tenant', 'resident')),
  household text NOT NULL CHECK (household IN ('owner', 'tenant')),
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('active', 'invited')),
  invited_by_member_id uuid REFERENCES memberships (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  -- One membership per phone number per flat.
  UNIQUE (flat_id, phone),
  UNIQUE (id, society_id),
  CHECK (status = 'invited' OR user_id IS NOT NULL),
  -- Owners lead the owner household, tenants the tenant household; residents belong to either.
  CHECK (
    (role = 'owner' AND household = 'owner')
    OR (role = 'tenant' AND household = 'tenant')
    OR role = 'resident'
  )
);
CREATE TRIGGER memberships_updated_at BEFORE UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- /me lists the user's active flats.
CREATE INDEX memberships_user_active_idx ON memberships (user_id) WHERE status = 'active';
-- Signing in activates invitations for that number.
CREATE INDEX memberships_invited_phone_idx ON memberships (phone) WHERE user_id IS NULL;
CREATE INDEX memberships_society_idx ON memberships (society_id, flat_id);
