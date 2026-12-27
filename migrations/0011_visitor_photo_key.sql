-- The photo bucket is private: an entry keeps the photo's key in it, and the API signs a link to
-- view it on every read. URLs stored by 0010 (development data only) are cleared.

ALTER TABLE gate_entries RENAME COLUMN photo_url TO photo_key;
UPDATE gate_entries SET photo_key = NULL WHERE photo_key LIKE 'http%';
