-- PROJ-1276: deployment administrators. ADMIN_EMAILS is copied into the list once and then
-- ignored; the single seed row records that it has happened.
CREATE TABLE deployment_admins (
	email TEXT PRIMARY KEY COLLATE NOCASE,
	added_at INTEGER NOT NULL
);
CREATE TABLE deployment_admin_seed (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	seeded_at INTEGER NOT NULL
);
