-- PROJ-1276: what deployment administrators did. Entries have no foreign keys, so they outlive
-- the person and the workspace they name.
CREATE TABLE deployment_activity (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	created_at INTEGER NOT NULL,
	actor_id TEXT NOT NULL,
	actor_email TEXT NOT NULL,
	action TEXT NOT NULL,
	target_email TEXT,
	workspace_id TEXT,
	workspace_slug TEXT
);
ALTER TABLE deployment_admins ADD COLUMN added_by TEXT;
