-- Action attribution snapshots and opt-in token display labels.
--
-- 1. api_tokens.display_name is an explicit, opt-in shareable label for comments and
--    activity. Existing rows default to NULL so private api_tokens.name values are
--    never exposed.
-- 2. issue_comments.agent_name, issues.agent_name, and activity.(author_kind,
--    agent_name) snapshot the resolved acting label at write time so 90-day
--    agent_sessions retention cleanup and token updates/revocation never rewrite
--    history.

ALTER TABLE api_tokens ADD COLUMN display_name TEXT;
ALTER TABLE issue_comments ADD COLUMN agent_name TEXT;
ALTER TABLE issues ADD COLUMN agent_name TEXT;
ALTER TABLE activity ADD COLUMN author_kind TEXT;
ALTER TABLE activity ADD COLUMN agent_name TEXT;
