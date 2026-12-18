-- PROJ-1176: getIssue reads the feedback that became the issue; without an index that is
-- a scan of the whole feedback table.
CREATE INDEX IF NOT EXISTS `idx_feedback_linked_issue` ON `feedback` (`linked_issue_id`);
PRAGMA optimize;
