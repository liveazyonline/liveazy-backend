-- Updates become notices: renamed, with an expiry and an audience (blocks).
--   expire_at   after it, the notice is never shown or counted.
--   block_ids   the blocks it is for; empty = every flat of the society.

ALTER TABLE updates RENAME TO notices;
ALTER TABLE update_images RENAME TO notice_images;
ALTER TABLE update_reads RENAME TO notice_reads;
ALTER TABLE notice_images RENAME COLUMN update_id TO notice_id;
ALTER TABLE notice_reads RENAME COLUMN update_id TO notice_id;

ALTER INDEX updates_society_idx RENAME TO notices_society_idx;
ALTER INDEX update_images_update_idx RENAME TO notice_images_notice_idx;
ALTER TRIGGER updates_updated_at ON notices RENAME TO notices_updated_at;

ALTER TABLE notices ADD COLUMN expire_at timestamptz;
UPDATE notices SET expire_at = posted_at + interval '30 days';
ALTER TABLE notices ALTER COLUMN expire_at SET NOT NULL;
ALTER TABLE notices ADD CONSTRAINT notices_expire_after_posted CHECK (expire_at > posted_at);

ALTER TABLE notices DROP COLUMN kind;

ALTER TABLE notices ADD COLUMN block_ids uuid[] NOT NULL DEFAULT '{}';
