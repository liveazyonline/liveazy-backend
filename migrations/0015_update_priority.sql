-- An update's priority replaces the pinned flag: "important" updates are listed first.
-- An enum (not text) so that sorting by it puts important before normal, using the index.

CREATE TYPE update_priority AS ENUM ('normal', 'important');

ALTER TABLE updates ADD COLUMN priority update_priority NOT NULL DEFAULT 'normal';
UPDATE updates SET priority = 'important' WHERE pinned;

DROP INDEX updates_society_idx;
ALTER TABLE updates DROP COLUMN pinned;
CREATE INDEX updates_society_idx ON updates (society_id, priority DESC, posted_at DESC, id DESC);
