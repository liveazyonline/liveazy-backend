-- Deleting an account archives it: the row stays (so entries, payments and requests keep their
-- link) but the person is anonymised, and the phone number can sign up again as a new account.
ALTER TABLE users ADD COLUMN deleted_at timestamptz;
ALTER TABLE users DROP CONSTRAINT users_phone_key;
CREATE UNIQUE INDEX users_phone_live_idx ON users (phone) WHERE deleted_at IS NULL;
