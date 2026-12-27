-- Feature switches: a row only while a feature is turned OFF for a society (turning it on deletes
-- the row, so no rows = everything on).
CREATE TABLE disabled_features (
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  feature text NOT NULL CHECK (
    feature IN ('dues', 'expenses', 'gate', 'complaints', 'notices', 'amenities', 'flats', 'guards')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (society_id, feature)
);

-- Who closed an SOS: a guard or the society admin.
ALTER TABLE sos_events ADD COLUMN resolved_by_user_id uuid REFERENCES users (id);
CREATE INDEX sos_events_resolved_by_idx ON sos_events (resolved_by_user_id)
  WHERE resolved_by_user_id IS NOT NULL;
