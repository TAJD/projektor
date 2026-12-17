CREATE TABLE IF NOT EXISTS project_tags (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_fold TEXT NOT NULL,
  color TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS project_tags_project_fold_uq ON project_tags(project_id, name_fold);
CREATE INDEX IF NOT EXISTS project_tags_ws_fold_idx ON project_tags(workspace_id, name_fold);

CREATE TABLE IF NOT EXISTS issue_tags (
  issue_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  PRIMARY KEY (issue_id, tag_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS issue_tags_ws_tag_idx ON issue_tags(workspace_id, tag_id, issue_id);
CREATE INDEX IF NOT EXISTS issue_tags_ws_project_idx ON issue_tags(workspace_id, project_id, tag_id);

DROP TABLE IF EXISTS _proj1163_labels;
CREATE TABLE _proj1163_labels (
  issue_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_fold TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  pos INTEGER NOT NULL
);
INSERT INTO _proj1163_labels (issue_id, workspace_id, project_id, name, name_fold, seen_at, pos)
SELECT i.id, i.workspace_id, i.project_id,
       rtrim(substr(trim(x.value, ' ' || char(9) || char(10) || char(13)), 1, 50), ' ' || char(9) || char(10) || char(13)),
       lower(rtrim(substr(trim(x.value, ' ' || char(9) || char(10) || char(13)), 1, 50), ' ' || char(9) || char(10) || char(13))),
       i.created_at,
       j.key * 1000 + x.key
FROM issues i
JOIN projects p ON p.id = i.project_id AND p.workspace_id = i.workspace_id,
json_each(CASE WHEN json_valid(i.labels)
               THEN CASE WHEN json_type(i.labels) = 'array' THEN i.labels ELSE '[]' END
               ELSE '[]' END) j,
json_each(CASE WHEN j.type <> 'text' THEN '[]'
               WHEN json_valid(j.value)
               THEN CASE WHEN json_type(j.value) = 'array' THEN j.value ELSE json_array(j.value) END
               ELSE json_array(j.value) END) x
WHERE x.type = 'text'
  AND trim(x.value, ' ' || char(9) || char(10) || char(13)) <> '';

INSERT OR IGNORE INTO project_tags (id, workspace_id, project_id, name, name_fold, color, created_at, updated_at)
SELECT
  lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
    lower(hex(randomblob(6))),
  workspace_id, project_id, name, name_fold,
  CASE (ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY seen_at, issue_id, pos) - 1) % 8
    WHEN 0 THEN '#e5484d' WHEN 1 THEN '#f76b15' WHEN 2 THEN '#ffb224' WHEN 3 THEN '#46a758'
    WHEN 4 THEN '#12a594' WHEN 5 THEN '#0090ff' WHEN 6 THEN '#8e4ec6' ELSE '#d6409f' END,
  seen_at, seen_at
FROM (
  SELECT l.*, ROW_NUMBER() OVER (PARTITION BY project_id, name_fold ORDER BY seen_at, issue_id, pos) AS first_rank
  FROM _proj1163_labels l
)
WHERE first_rank = 1;

INSERT OR IGNORE INTO issue_tags (issue_id, tag_id, workspace_id, project_id)
SELECT l.issue_id, t.id, l.workspace_id, l.project_id
FROM _proj1163_labels l
JOIN project_tags t
  ON t.project_id = l.project_id AND t.workspace_id = l.workspace_id AND t.name_fold = l.name_fold;

DROP TABLE IF EXISTS _proj1163_labels;
PRAGMA optimize;
