-- PROJ-1187: a per-project sprint number, so a sprint has a human-readable address
-- (/projects/KEY/sprints/N/slug, ref KEY/sprint/N). Numbers are never reused: sprints are
-- hard-deleted, and a reused number would silently repoint every shared link to the old
-- sprint. projects.sprint_seq is the last number handed out; createSprint bumps it and
-- inserts with it in one batch. The unique index is the backstop.
ALTER TABLE sprints ADD COLUMN number INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN sprint_seq INTEGER NOT NULL DEFAULT 0;

UPDATE sprints SET number = numbered.rn
FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY workspace_id, project_id ORDER BY created_at, id) AS rn
  FROM sprints
) AS numbered
WHERE sprints.id = numbered.id;

UPDATE projects SET sprint_seq = counted.max_number
FROM (
  SELECT workspace_id, project_id, MAX(number) AS max_number
  FROM sprints
  GROUP BY workspace_id, project_id
) AS counted
WHERE projects.id = counted.project_id AND projects.workspace_id = counted.workspace_id;

CREATE UNIQUE INDEX IF NOT EXISTS sprints_ws_project_number_uq ON sprints(workspace_id, project_id, number);

PRAGMA optimize;
