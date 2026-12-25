-- The comments resource and list_comments tail fetch the newest rows for one issue in
-- chronological order. The existing issue_id-only index still has to scan and sort the
-- whole thread; this composite index supports a bounded descending range scan.
CREATE INDEX `issue_comments_issue_created_idx` ON `issue_comments` (`issue_id`, `created_at`);

PRAGMA optimize;
