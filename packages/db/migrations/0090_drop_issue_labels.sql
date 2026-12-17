DROP INDEX IF EXISTS idx_issue_labels_ws_label_lower;
DROP INDEX IF EXISTS idx_issue_labels_ws_label;
DROP TABLE IF EXISTS issue_labels;
ALTER TABLE issues DROP COLUMN labels;
