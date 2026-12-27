-- The society admin: the one person who runs a society in the web dashboard. Linked to the society
-- like a guard is (a row with start and end), not through a flat, because an admin may or may not
-- live in the society. If they do, they also have a normal flat membership; the two are independent.
CREATE TABLE admin_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER admin_assignments_updated_at BEFORE UPDATE ON admin_assignments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- One current admin per society. To allow more later, drop this index.
CREATE UNIQUE INDEX admin_assignments_society_current_idx
  ON admin_assignments (society_id) WHERE ended_at IS NULL;
-- Sign-in and every request look the person up by user.
CREATE INDEX admin_assignments_user_current_idx
  ON admin_assignments (user_id) WHERE ended_at IS NULL;

-- The web dashboard signs in with one-time codes too.
ALTER TABLE otp_challenges DROP CONSTRAINT otp_challenges_app_check;
ALTER TABLE otp_challenges ADD CONSTRAINT otp_challenges_app_check
  CHECK (app IN ('resident', 'guard', 'admin'));
