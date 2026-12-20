-- PROJ-1187: a per-project sprint number, so a sprint has a human-readable address
-- (/projects/KEY/sprints/N/slug, ref KEY/sprint/N). Allocated on create the same way
-- issue numbers are: MAX(number)+1 inside the INSERT, with this unique index as the backstop.
ALTER TABLE sprints ADD COLUMN number INTEGER NOT NULL DEFAULT 0;

UPDATE sprints SET number = (
  SELECT r.rn FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY workspace_id, project_id ORDER BY created_at, id) AS rn
    FROM sprints
  ) r WHERE r.id = sprints.id
);

CREATE UNIQUE INDEX IF NOT EXISTS sprints_ws_project_number_uq ON sprints(workspace_id, project_id, number);

PRAGMA optimize;
