-- PROJ-1284: the titles a page used to have, so [[Old title]] still finds it after a rename.
-- A page that has the title now always wins over one that used to have it.
CREATE TABLE wiki_title_aliases (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title_fold TEXT NOT NULL,
  page_id TEXT NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, title_fold)
);
CREATE INDEX wiki_title_aliases_page_id_idx ON wiki_title_aliases(page_id);

-- Earlier renames, as far as page history shows them; the latest use of a title wins.
-- ASCII titles only: SQLite's lower() can't fold the rest the way the app does.
INSERT OR REPLACE INTO wiki_title_aliases (workspace_id, title_fold, page_id, created_at)
SELECT p.workspace_id, lower(r.title), p.id, r.created_at
FROM wiki_revisions r JOIN wiki_pages p ON p.id = r.page_id
WHERE r.title <> '' AND r.title NOT GLOB '*[^ -~]*' AND lower(r.title) <> lower(p.title)
ORDER BY r.created_at, r.rowid;

UPDATE wiki_links SET target_page_id = (
  SELECT a.page_id FROM wiki_title_aliases a JOIN wiki_pages p ON p.id = a.page_id
  WHERE a.workspace_id = wiki_links.workspace_id AND a.title_fold = wiki_links.target_fold
    AND p.deleted_at IS NULL)
WHERE target_page_id IS NULL AND target_kind = 'title';
PRAGMA optimize;
