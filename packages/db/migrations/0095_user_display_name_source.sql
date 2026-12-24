-- Distinguish an auto-generated email-prefix fallback from a verified identity
-- provider name, an explicit user choice, or a skipped first-sign-in prompt.
-- Existing rows stay NULL so previously stored names are preserved without
-- prompting already-active users.

ALTER TABLE users ADD COLUMN name_source TEXT;
