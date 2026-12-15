CREATE TABLE IF NOT EXISTS wiki_share_tokens (
  id TEXT PRIMARY KEY,
  wiki_page_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wiki_share_tokens_page ON wiki_share_tokens(wiki_page_id);
PRAGMA optimize;
