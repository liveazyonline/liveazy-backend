-- A removed emergency contact is archived, not deleted; the number can be added again.
ALTER TABLE emergency_contacts ADD COLUMN archived_at timestamptz;
ALTER TABLE emergency_contacts DROP CONSTRAINT emergency_contacts_user_id_phone_key;
CREATE UNIQUE INDEX emergency_contacts_user_phone_live_idx ON emergency_contacts (user_id, phone)
  WHERE archived_at IS NULL;
