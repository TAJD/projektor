-- PROJ-1204 / PROJ-1205: tokens expire, and credentials lapse when their owner stops
-- signing in. Additive columns with defaults: the previous Worker version keeps working.
ALTER TABLE users ADD COLUMN last_sign_in_at INTEGER;
ALTER TABLE workspaces ADD COLUMN max_token_lifetime_days INTEGER NOT NULL DEFAULT 90;
ALTER TABLE workspaces ADD COLUMN credential_lapse_days INTEGER NOT NULL DEFAULT 30;

-- Nobody lapses on upgrade day.
UPDATE users SET last_sign_in_at = unixepoch();

-- Tokens with no expiry get 90 days; any expiry more than 365 days away is cut to 365.
UPDATE api_tokens SET expires_at = unixepoch() + 90 * 86400 WHERE expires_at IS NULL;
UPDATE api_tokens SET expires_at = unixepoch() + 365 * 86400 WHERE expires_at > unixepoch() + 365 * 86400;
