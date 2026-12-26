-- Explicit workspace access requests for invite-only workspaces.
-- Partial unique index enforces at most one pending request per (workspace, user)
-- while keeping resolved (approved/rejected) history intact.
CREATE TABLE IF NOT EXISTS workspace_access_requests (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  message TEXT,
  created_at INTEGER NOT NULL,
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at INTEGER,
  assigned_role TEXT CHECK (assigned_role IS NULL OR assigned_role IN ('owner', 'admin', 'member', 'viewer'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_access_requests_one_pending
  ON workspace_access_requests(workspace_id, user_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_workspace_access_requests_ws_status
  ON workspace_access_requests(workspace_id, status, created_at);
