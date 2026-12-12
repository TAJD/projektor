-- ideaboost-scrum (fork): the school's daily scrum. Read and written only by
-- apps/api/src/school/daily/. No foreign keys on purpose: D1 enforces them, and an
-- ON DELETE action would need an entry in the upstream FK cleanup allowlist. Rows are
-- always read through workspace_id, so an orphan left by a deleted workspace is inert.

-- Who speaks in the daily, in what order, what they are called out loud, and their
-- Discord identity (avatar bytes live in R2 under school/daily/avatars/).
CREATE TABLE school_daily_members (
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  call_names TEXT NOT NULL DEFAULT '[]',
  discord_id TEXT,
  avatar_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);

-- The school calendar: one row per known date. school = 1 for a school day, 0 for a
-- day off. Dates with no row fall back to "weekdays are school days".
CREATE TABLE school_days (
  workspace_id TEXT NOT NULL,
  date TEXT NOT NULL,
  school INTEGER NOT NULL,
  event TEXT,
  PRIMARY KEY (workspace_id, date)
);

-- One speaker's yesterday / today / blockers on one date (JST).
CREATE TABLE school_daily_entries (
  workspace_id TEXT NOT NULL,
  date TEXT NOT NULL,
  user_id TEXT NOT NULL,
  yesterday TEXT NOT NULL DEFAULT '',
  today TEXT NOT NULL DEFAULT '',
  blockers TEXT NOT NULL DEFAULT '',
  absent INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, date, user_id)
);

-- The notes of the non-member turns on one date: general announcements and the
-- teacher's comments.
CREATE TABLE school_daily_notes (
  workspace_id TEXT NOT NULL,
  date TEXT NOT NULL,
  phase TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, date, phase)
);
