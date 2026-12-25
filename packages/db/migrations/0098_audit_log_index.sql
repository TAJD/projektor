-- PROJ-1203: list_audit_log reads a small slice of activity newest first. A partial index holds
-- only that slice, so the read never walks issue, wiki or ordinary project history.
-- services/audit-log.ts repeats this WHERE; change both together.
CREATE INDEX IF NOT EXISTS activity_audit_idx ON activity (workspace_id, created_at, id)
WHERE entity_type IN ('member', 'credential', 'group', 'workspace')
   OR (entity_type = 'project' AND (json_extract(diff, '$.grant') IS NOT NULL OR json_extract(diff, '$.revokedGrant') IS NOT NULL));
--> statement-breakpoint
PRAGMA optimize;
