-- Action attribution snapshots.
--
-- issue_comments.agent_name, issues.agent_name, and activity.(author_kind,
-- agent_name) snapshot the resolved acting label at write time so 90-day
-- agent_sessions retention cleanup never rewrites history. The label comes only
-- from the acting agent session, when the call names it explicitly.

ALTER TABLE issue_comments ADD COLUMN agent_name TEXT;
ALTER TABLE issues ADD COLUMN agent_name TEXT;
ALTER TABLE activity ADD COLUMN author_kind TEXT;
ALTER TABLE activity ADD COLUMN agent_name TEXT;
