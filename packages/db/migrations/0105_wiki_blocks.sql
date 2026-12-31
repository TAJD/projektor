-- PROJ-1300: each wiki page is also stored as its top-level blocks, so a block has a lasting id.
-- wiki_pages.content stays the page. No page is converted here: one with no rows counts as a
-- single block and is split by its next content save.
CREATE TABLE wiki_blocks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
  ord TEXT NOT NULL,
  type TEXT NOT NULL,
  markdown TEXT NOT NULL,
  gap TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX wiki_blocks_page_ord_idx ON wiki_blocks(page_id, ord);
PRAGMA optimize;
