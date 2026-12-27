-- A removed invite was never joined (no user), so archived rows may have no user either.
ALTER TABLE memberships DROP CONSTRAINT memberships_user_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_user_check
  CHECK (status = 'invited' OR user_id IS NOT NULL OR archived_at IS NOT NULL);
