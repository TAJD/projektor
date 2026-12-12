-- Optional display colour for a project (hex or named, e.g. "#e5484d"), picked
-- in the project edit UI and used to tint the project key badge and issue refs.
-- NULL = no colour, the badge renders as before.
ALTER TABLE projects ADD COLUMN color TEXT;
