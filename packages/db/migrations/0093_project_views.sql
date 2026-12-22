-- PROJ-1197: when each user last opened each project, so project lists can be ordered
-- most recently viewed first. One row per (user, project); recordProjectView upserts it
-- and skips the write while the stored viewed_at is recent.
CREATE TABLE project_views (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  viewed_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, project_id)
);
CREATE INDEX project_views_user_ws_viewed_idx ON project_views(user_id, workspace_id, viewed_at DESC);
PRAGMA optimize;
