ALTER TABLE issues ADD COLUMN rank REAL NOT NULL DEFAULT 0;

UPDATE issues SET rank = ranked.rn * 1024
FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY created_at DESC, id DESC) AS rn
  FROM issues
) AS ranked
WHERE issues.id = ranked.id;

CREATE INDEX IF NOT EXISTS idx_issues_workspace_rank ON issues (workspace_id, rank, id);

DROP INDEX IF EXISTS idx_issues_dor_ready_null;
CREATE INDEX IF NOT EXISTS idx_issues_dor_ready_null ON issues(workspace_id) WHERE dor_ready IS NULL;

DROP INDEX IF EXISTS idx_issues_open_by_workspace;
CREATE INDEX IF NOT EXISTS idx_issues_open_by_workspace ON issues(workspace_id)
WHERE COALESCE(NULLIF(status_category, ''), status) NOT IN ('done','cancelled');

PRAGMA optimize;
