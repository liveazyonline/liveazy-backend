-- Blocks and flats are added by the LivEazy team, so nothing breaks for residents. The society
-- admin sends a request ("add block D", or something else), and the team answers it: done, or
-- declined with a reason.
CREATE TABLE structure_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies (id) ON DELETE CASCADE,
  requested_by_user_id uuid NOT NULL REFERENCES users (id),
  kind text NOT NULL CHECK (kind IN ('add_block', 'add_flats', 'other')),
  -- add_block: the new block's name, and its size.
  block text CHECK (char_length(block) BETWEEN 1 AND 3),
  floors smallint CHECK (floors BETWEEN 1 AND 60),
  flats_per_floor smallint CHECK (flats_per_floor BETWEEN 1 AND 20),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'done', 'declined')),
  -- The team's reply, e.g. why it was declined.
  response text CHECK (char_length(response) <= 300),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'add_block' OR (block IS NOT NULL AND floors IS NOT NULL AND flats_per_floor IS NOT NULL)),
  CHECK (kind <> 'other' OR char_length(note) > 0),
  CHECK ((status = 'sent') = (resolved_at IS NULL))
);
CREATE TRIGGER structure_requests_updated_at BEFORE UPDATE ON structure_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX structure_requests_society_idx ON structure_requests (society_id, created_at DESC, id DESC);
CREATE INDEX structure_requests_requested_by_idx ON structure_requests (requested_by_user_id);
