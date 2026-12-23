-- Delegated project creation: a workspace owner/admin can let a member create
-- projects without making them a workspace admin. The member-level flag gates new
-- project creation only; the project keeps an explicit direct admin grant for its
-- creator so access to that project stays independent of the delegation flag.
ALTER TABLE workspace_members ADD COLUMN can_create_projects INTEGER NOT NULL DEFAULT 0;

-- Direct user-to-project grants. Effective project access is the strongest grant
-- across group_project_grants and this table; workspace owner/admin still bypass both.
CREATE TABLE project_access_grants (
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE cascade,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE cascade,
	role TEXT NOT NULL,
	PRIMARY KEY (project_id, user_id)
);

CREATE INDEX project_access_grants_user_idx ON project_access_grants(user_id);

PRAGMA optimize;
