-- Nothing is deleted when someone leaves a flat: memberships, their vehicles and their gate passes
-- are archived. Archived rows keep their history but no longer count.
--   memberships.status  also 'removed' (taken out by an owner / tenant) and 'declined' ("Not me").
--   vehicles.archived_at, gate_passes.cancelled_at.

ALTER TABLE memberships DROP CONSTRAINT memberships_status_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_status_check
  CHECK (status IN ('active', 'invited', 'removed', 'declined'));
ALTER TABLE memberships DROP CONSTRAINT memberships_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_user_check
  CHECK (status IN ('invited', 'declined') OR user_id IS NOT NULL);
ALTER TABLE memberships DROP CONSTRAINT memberships_check2;
ALTER TABLE memberships ADD CONSTRAINT memberships_invite_expiry_check
  CHECK (status <> 'invited' OR invite_expires_at IS NOT NULL);
ALTER TABLE memberships ADD COLUMN archived_at timestamptz;
ALTER TABLE memberships ADD COLUMN archived_by_member_id uuid REFERENCES memberships (id) ON DELETE SET NULL;
ALTER TABLE memberships ADD CONSTRAINT memberships_archived_check
  CHECK ((status IN ('removed', 'declined')) = (archived_at IS NOT NULL));

-- A number can be added again after it was removed or declined; one tenant at a time.
ALTER TABLE memberships DROP CONSTRAINT memberships_flat_id_phone_key;
CREATE UNIQUE INDEX memberships_flat_phone_live_idx ON memberships (flat_id, phone)
  WHERE status IN ('active', 'invited');
DROP INDEX memberships_one_tenant_per_flat;
CREATE UNIQUE INDEX memberships_one_tenant_per_flat ON memberships (flat_id)
  WHERE role = 'tenant' AND status IN ('active', 'invited');
-- The invite cap counts everything added in the last day, archived or not.
CREATE INDEX memberships_flat_created_idx ON memberships (flat_id, created_at DESC);

ALTER TABLE vehicles ADD COLUMN archived_at timestamptz;
ALTER TABLE vehicles DROP CONSTRAINT vehicles_society_id_number_key;
CREATE UNIQUE INDEX vehicles_society_number_live_idx ON vehicles (society_id, number)
  WHERE archived_at IS NULL;

ALTER TABLE gate_passes ADD COLUMN cancelled_at timestamptz;
