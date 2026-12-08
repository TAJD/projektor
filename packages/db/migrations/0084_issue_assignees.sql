-- Multiple assignees per issue (Dec 2026): an issue can be assigned to several
-- workspace members. This join table is the source of truth for the set;
-- issues.assignee_id stays as the first assignee (denormalized, kept in sync
-- by the service on every write) so existing single-assignee reads keep working.
-- Backfill: every issue that already has an assignee keeps it at position 0.
CREATE TABLE issue_assignees (
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, user_id)
);
CREATE INDEX issue_assignees_issue_idx ON issue_assignees(issue_id);
CREATE INDEX issue_assignees_user_idx ON issue_assignees(workspace_id, user_id);
INSERT INTO issue_assignees (issue_id, user_id, workspace_id, position, created_at)
  SELECT id, assignee_id, workspace_id, 0, created_at FROM issues WHERE assignee_id IS NOT NULL;
PRAGMA optimize;
