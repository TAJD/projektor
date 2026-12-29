-- PROJ-1272: addresses are matched without regard to capitals. Not unique, because
-- duplicates made before this are left for the operator.
CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));
PRAGMA optimize;
