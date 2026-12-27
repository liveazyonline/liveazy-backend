-- Which society and flat a resident's feedback came from, so support knows where to look.
ALTER TABLE feedback
  ADD COLUMN society_id uuid REFERENCES societies (id) ON DELETE SET NULL,
  ADD COLUMN flat_id uuid REFERENCES flats (id) ON DELETE SET NULL;
CREATE INDEX feedback_user_created_idx ON feedback (user_id, created_at DESC);
