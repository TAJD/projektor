INSERT INTO projects (id, workspace_id, name, key, slug, created_at, updated_at)
SELECT
  lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
    lower(hex(randomblob(6))),
  w.id, 'Wiki',
  CASE WHEN EXISTS (SELECT 1 FROM projects k WHERE k.workspace_id = w.id AND k.key = 'WIKI')
    THEN 'WIKI' || upper(hex(randomblob(2))) ELSE 'WIKI' END,
  CASE WHEN EXISTS (SELECT 1 FROM projects s WHERE s.workspace_id = w.id AND s.slug = 'wiki')
    THEN 'wiki-' || lower(hex(randomblob(3))) ELSE 'wiki' END,
  CAST(strftime('%s', 'now') AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER)
FROM workspaces w
WHERE EXISTS (SELECT 1 FROM wiki_pages p WHERE p.workspace_id = w.id AND p.project_id IS NULL)
  AND NOT EXISTS (SELECT 1 FROM projects pr WHERE pr.workspace_id = w.id AND pr.archived_at IS NULL);

UPDATE wiki_pages SET project_id = (
  SELECT pr.id FROM projects pr
  WHERE pr.workspace_id = wiki_pages.workspace_id AND pr.archived_at IS NULL
  ORDER BY pr.created_at, pr.id
  LIMIT 1
)
WHERE project_id IS NULL;

CREATE TABLE IF NOT EXISTS _proj309_orphan_check (orphans INTEGER NOT NULL CHECK (orphans = 0));
INSERT INTO _proj309_orphan_check SELECT COUNT(*) FROM wiki_pages WHERE project_id IS NULL;
DROP TABLE _proj309_orphan_check;
