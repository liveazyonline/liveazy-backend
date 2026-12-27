-- Complaints: a resident raises one for their flat (or a common area); the society office
-- acknowledges it, and later moves it on. The four steps are sent, acknowledged, in_progress and
-- resolved; a resolved one is closed once the resident confirms it is fixed, or goes back to
-- 'sent' if they reopen it.
CREATE TABLE complaints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  raised_by_user_id uuid NOT NULL REFERENCES users (id),
  category text NOT NULL CHECK (
    category IN ('plumbing', 'electrical', 'lift', 'cleaning', 'security', 'parking', 'noise', 'other')
  ),
  area text NOT NULL CHECK (area IN ('flat', 'common')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  details text NOT NULL DEFAULT '' CHECK (char_length(details) <= 500),
  photo_key text,
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'acknowledged', 'in_progress', 'resolved')),
  -- When the resident confirmed a resolved complaint is fixed (closed for good).
  confirmed_at timestamptz,
  acknowledged_by_user_id uuid REFERENCES users (id),
  acknowledged_at timestamptz,
  client_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flat_id, society_id) REFERENCES flats (id, society_id) ON DELETE CASCADE,
  -- A retried request returns the first complaint instead of making a second.
  UNIQUE (raised_by_user_id, client_id),
  CHECK (confirmed_at IS NULL OR status = 'resolved')
);
CREATE TRIGGER complaints_updated_at BEFORE UPDATE ON complaints
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- The resident's list (latest activity first) and the admin's list and counts.
CREATE INDEX complaints_flat_idx ON complaints (flat_id, updated_at DESC, id DESC);
CREATE INDEX complaints_society_idx ON complaints (society_id, status, created_at DESC, id DESC);
CREATE INDEX complaints_acknowledged_by_idx ON complaints (acknowledged_by_user_id)
  WHERE acknowledged_by_user_id IS NOT NULL;

-- What happened, oldest first: the resident's messages and the office's replies. A step that
-- changed the status has `status_after`; a step with no `text` is just the status change (the apps
-- word it in the person's language).
CREATE TABLE complaint_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES complaints (id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES users (id),
  source text NOT NULL CHECK (source IN ('resident', 'office')),
  text text CHECK (char_length(text) BETWEEN 1 AND 300),
  status_after text CHECK (status_after IN ('sent', 'acknowledged', 'in_progress', 'resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (text IS NOT NULL OR status_after IS NOT NULL)
);
CREATE INDEX complaint_events_complaint_idx ON complaint_events (complaint_id, created_at, id);
CREATE INDEX complaint_events_author_idx ON complaint_events (author_user_id);
