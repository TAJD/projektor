-- PROJ-1186/1188: the manual issue order. rank is "<bucket>|<fractional-indexing key>",
-- compared as plain BINARY strings; lower sorts higher. One order per workspace.
ALTER TABLE issues ADD COLUMN rank TEXT NOT NULL DEFAULT '';

-- Backfill each workspace newest first, all in bucket 0. A key is the fractional-indexing
-- integer "e" + 5 base62 digits (6 chars, values 0..62^5-1), spaced 16 apart so a move into
-- a gap still lands on a short integer key, with room for 57M issues per workspace.
UPDATE issues SET rank = '0|e'
	|| substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (ranked.v / 14776336) % 62 + 1, 1)
	|| substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (ranked.v / 238328) % 62 + 1, 1)
	|| substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (ranked.v / 3844) % 62 + 1, 1)
	|| substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (ranked.v / 62) % 62 + 1, 1)
	|| substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ranked.v % 62 + 1, 1)
FROM (
  SELECT id, 16 * ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY created_at DESC, id DESC) AS v
  FROM issues
) AS ranked
WHERE issues.id = ranked.id;

-- '' is "not yet ranked": what a Worker that predates this column inserts (one still serving
-- between this migration and the deploy, or after a rollback). It sorts first, and the next
-- create or move in the workspace, or the daily cron, gives such rows real keys
-- (services/rank-rebalance.ts). So uniqueness covers only real keys: two writers that compute
-- the same key collide instead of tying, while any number of '' rows can coexist.
CREATE UNIQUE INDEX IF NOT EXISTS idx_issues_workspace_rank_unique ON issues (workspace_id, rank)
WHERE rank <> '';
CREATE INDEX IF NOT EXISTS idx_issues_unranked ON issues (workspace_id) WHERE rank = '';

-- The rank-order indexes for workspace and project-filtered pages; id breaks ties between ''
-- rows, so a page cursor of (rank, id) is exact.
CREATE INDEX IF NOT EXISTS idx_issues_workspace_rank ON issues (workspace_id, rank, id);
CREATE INDEX IF NOT EXISTS idx_issues_ws_project_rank ON issues (workspace_id, project_id, rank, id);

-- Only rows whose key outgrew the rebalance threshold (services/rank-rebalance.ts,
-- RANK_REBALANCE_MAX_LENGTH), so the daily cron finds them without scanning issues.
CREATE INDEX IF NOT EXISTS idx_issues_long_rank ON issues (workspace_id) WHERE length(rank) > 24;

-- A workspace whose keys are being rewritten from one bucket into the next, a bounded batch
-- per cron tick. The row is the resume point; it is deleted when from_bucket is empty.
-- processed_at is the last tick that served it: ticks serve the least recently served first.
CREATE TABLE IF NOT EXISTS rank_rebalances (
  workspace_id TEXT PRIMARY KEY,
  from_bucket INTEGER NOT NULL,
  to_bucket INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  processed_at INTEGER NOT NULL DEFAULT 0
);

-- Without planner stats SQLite breaks equal-cost ties toward the newest index, so the rank
-- indexes above would steal the workspace_id scans of these two; recreating them after
-- keeps them the newest, as they were before 0090.
DROP INDEX IF EXISTS idx_issues_dor_ready_null;
CREATE INDEX IF NOT EXISTS idx_issues_dor_ready_null ON issues(workspace_id) WHERE dor_ready IS NULL;

DROP INDEX IF EXISTS idx_issues_open_by_workspace;
CREATE INDEX IF NOT EXISTS idx_issues_open_by_workspace ON issues(workspace_id)
WHERE COALESCE(NULLIF(status_category, ''), status) NOT IN ('done','cancelled');

PRAGMA optimize;
