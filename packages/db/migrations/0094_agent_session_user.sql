-- PROJ-1211: a session belongs to the user who registered it, whichever of their credentials
-- they act with. Rows with no pk/pat credential to derive it from stay NULL: admin-only.
ALTER TABLE agent_sessions ADD COLUMN user_id TEXT;

UPDATE agent_sessions
SET user_id = (SELECT user_id FROM api_tokens WHERE api_tokens.id = agent_sessions.credential_id)
WHERE credential_id IS NOT NULL;
