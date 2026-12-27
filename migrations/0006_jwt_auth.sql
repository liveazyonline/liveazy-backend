-- Sign-in moves to JWTs: no tokens are stored any more. Each request's token is checked against
-- its user row: status 'disabled' turns the account off, and every request, refresh and
-- sign-in is refused. Sign-out happens on the phone (it deletes its tokens).

DROP TABLE sessions;

ALTER TABLE users
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled'));

-- A code is deleted when it's used, so there's no "used" state any more. Unused codes (expired,
-- replaced, locked) are deleted an hour after they were made, once the hourly limit no longer
-- counts them.
ALTER TABLE otp_challenges DROP COLUMN consumed_at;
CREATE INDEX otp_challenges_created_idx ON otp_challenges (created_at);

-- Guards are users too: one account per person (phone). `is_guard` lets them into the guard app;
-- the societies they work at are their guard_assignments. Owner / tenant / resident stay on memberships (they
-- belong to a flat, not a person).
ALTER TABLE users ADD COLUMN is_guard boolean NOT NULL DEFAULT false;

INSERT INTO users (name, phone, status, is_guard)
SELECT name, phone, status, true FROM guards
ON CONFLICT (phone) DO UPDATE SET is_guard = true;

ALTER TABLE guard_assignments ADD COLUMN user_id uuid REFERENCES users (id) ON DELETE CASCADE;
UPDATE guard_assignments p SET user_id = u.id
FROM guards g JOIN users u ON u.phone = g.phone
WHERE p.guard_id = g.id;
ALTER TABLE guard_assignments ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE guard_assignments DROP COLUMN guard_id;
-- At most one current assignment per guard per society.
CREATE UNIQUE INDEX guard_assignments_current_unique
  ON guard_assignments (user_id, society_id) WHERE ended_at IS NULL;

DROP TABLE guards;

-- An invite works for 24 hours (sending it again renews it): a number left unanswered can't be
-- picked up later by someone else (Indian operators give unused numbers to new customers).
ALTER TABLE memberships ADD COLUMN invite_expires_at timestamptz;
UPDATE memberships SET invite_expires_at = now() + interval '24 hours' WHERE status = 'invited';
ALTER TABLE memberships ADD CHECK (status = 'active' OR invite_expires_at IS NOT NULL);
