-- Visitor photos are uploaded by the guard app straight to object storage; an entry keeps the
-- photo's URL instead of a key in the API's own file store. Old keys (development data) point at
-- files the API no longer serves, so they are cleared.

ALTER TABLE gate_entries RENAME COLUMN photo_key TO photo_url;
UPDATE gate_entries SET photo_url = NULL WHERE photo_url NOT LIKE 'http%';
