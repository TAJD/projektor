-- PROJ-1281: custom fields on sprints. Existing definitions stay on issues.
ALTER TABLE `custom_field_definitions` ADD COLUMN `applies_to` text NOT NULL DEFAULT 'issue' CHECK(`applies_to` IN ('issue','sprint'));

DROP INDEX `cfd_ws_proj_key_idx`;
CREATE UNIQUE INDEX `cfd_ws_proj_key_idx` ON `custom_field_definitions` (`workspace_id`, COALESCE(`project_id`, ''), `applies_to`, `key`);

CREATE TABLE `sprint_field_values` (
	`sprint_id` text NOT NULL REFERENCES `sprints`(`id`) ON DELETE CASCADE,
	`field_id` text NOT NULL REFERENCES `custom_field_definitions`(`id`) ON DELETE CASCADE,
	`value` text NOT NULL,
	PRIMARY KEY (`sprint_id`, `field_id`)
);
CREATE INDEX `sfv_field_value_idx` ON `sprint_field_values` (`field_id`, `value`, `sprint_id`);

PRAGMA optimize;
