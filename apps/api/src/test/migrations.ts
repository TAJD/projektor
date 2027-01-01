// Static ?raw imports — Vite inlines each file as a string literal at bundle time.
// Add a new import here whenever a migration is added to packages/db/migrations/.
import m0000 from "../../../../packages/db/migrations/0000_tidy_jigsaw.sql?raw";
import m0001 from "../../../../packages/db/migrations/0001_attachments.sql?raw";
import m0002 from "../../../../packages/db/migrations/0002_issue_number_unique.sql?raw";
import m0003 from "../../../../packages/db/migrations/0003_issue_parent_id.sql?raw";
import m0004 from "../../../../packages/db/migrations/0004_task_types.sql?raw";
import m0005 from "../../../../packages/db/migrations/0005_missing_indexes.sql?raw";
import m0006 from "../../../../packages/db/migrations/0006_rate_limit.sql?raw";
import m0007 from "../../../../packages/db/migrations/0007_issue_fts.sql?raw";
import m0008 from "../../../../packages/db/migrations/0008_issue_links.sql?raw";
import m0009 from "../../../../packages/db/migrations/0009_task_statuses.sql?raw";
import m0010 from "../../../../packages/db/migrations/0010_custom_fields.sql?raw";
import m0011 from "../../../../packages/db/migrations/0011_status_category.sql?raw";
import m0012 from "../../../../packages/db/migrations/0012_task_type_backfill.sql?raw";
import m0013 from "../../../../packages/db/migrations/0013_sprints.sql?raw";
import m0014 from "../../../../packages/db/migrations/0014_user_scoped_tokens.sql?raw";
import m0015 from "../../../../packages/db/migrations/0015_wiki_project_scope.sql?raw";
import m0016 from "../../../../packages/db/migrations/0016_seed_missing_task_types.sql?raw";
import m0017 from "../../../../packages/db/migrations/0017_share_tokens.sql?raw";
import m0018 from "../../../../packages/db/migrations/0018_agent_sessions.sql?raw";
import m0019 from "../../../../packages/db/migrations/0019_issue_file_claims.sql?raw";
import m0020 from "../../../../packages/db/migrations/0020_agent_messages.sql?raw";
import m0021 from "../../../../packages/db/migrations/0021_issue_leases.sql?raw";
import m0022 from "../../../../packages/db/migrations/0022_issue_completed_at.sql?raw";
import m0023 from "../../../../packages/db/migrations/0023_issue_flow_timestamps.sql?raw";
import m0024 from "../../../../packages/db/migrations/0024_project_agent_wip_limit.sql?raw";
import m0025 from "../../../../packages/db/migrations/0025_issue_completion_report.sql?raw";
import m0026 from "../../../../packages/db/migrations/0026_backfill_flow_timestamps.sql?raw";
import m0027 from "../../../../packages/db/migrations/0027_user_groups.sql?raw";
import m0028 from "../../../../packages/db/migrations/0028_downgrade_viewer_grants.sql?raw";
import m0029 from "../../../../packages/db/migrations/0029_issue_review_timestamp.sql?raw";
import m0030 from "../../../../packages/db/migrations/0030_backfill_review_timestamp.sql?raw";
import m0031 from "../../../../packages/db/migrations/0031_factory_health.sql?raw";
import m0032 from "../../../../packages/db/migrations/0032_claim_conflicts.sql?raw";
import m0033 from "../../../../packages/db/migrations/0033_custom_field_is_internal.sql?raw";
import m0034 from "../../../../packages/db/migrations/0034_issue_needs_audit.sql?raw";
import m0035 from "../../../../packages/db/migrations/0035_project_slug.sql?raw";
import m0036 from "../../../../packages/db/migrations/0036_feedback.sql?raw";
import m0037 from "../../../../packages/db/migrations/0037_issue_author_kind.sql?raw";
import m0038 from "../../../../packages/db/migrations/0038_attachment_kinds.sql?raw";
import m0039 from "../../../../packages/db/migrations/0039_wip_cap_denials.sql?raw";
import m0040 from "../../../../packages/db/migrations/0040_provisioning_removals.sql?raw";
import m0041 from "../../../../packages/db/migrations/0041_wiki_slug_unique.sql?raw";
import m0042 from "../../../../packages/db/migrations/0042_wiki_revision_title_summary.sql?raw";
import m0043 from "../../../../packages/db/migrations/0043_wiki_fts.sql?raw";
import m0044 from "../../../../packages/db/migrations/0044_wiki_links.sql?raw";
import m0045 from "../../../../packages/db/migrations/0045_wiki_frontmatter.sql?raw";
import m0046 from "../../../../packages/db/migrations/0046_wiki_page_templates.sql?raw";
import m0047 from "../../../../packages/db/migrations/0047_seed_wiki_templates.sql?raw";
import m0048 from "../../../../packages/db/migrations/0048_wiki_watchers.sql?raw";
import m0049 from "../../../../packages/db/migrations/0049_wiki_drafts.sql?raw";
import m0050 from "../../../../packages/db/migrations/0050_wiki_slug_slash_backfill.sql?raw";
import m0051 from "../../../../packages/db/migrations/0051_wiki_trash.sql?raw";
import m0052 from "../../../../packages/db/migrations/0052_wiki_trash_batch_id.sql?raw";
import m0053 from "../../../../packages/db/migrations/0053_backfill_templates_page_fts.sql?raw";
import m0054 from "../../../../packages/db/migrations/0054_project_archived_at.sql?raw";
import m0055 from "../../../../packages/db/migrations/0055_workspace_brand.sql?raw";
import m0056 from "../../../../packages/db/migrations/0056_hot_path_indexes.sql?raw";
import m0057 from "../../../../packages/db/migrations/0057_wiki_title_lower_index.sql?raw";
import m0058 from "../../../../packages/db/migrations/0058_issue_definition_of_ready.sql?raw";
import m0059 from "../../../../packages/db/migrations/0059_wiki_page_version.sql?raw";
import m0060 from "../../../../packages/db/migrations/0060_wiki_reserved_slug_rename.sql?raw";
import m0061 from "../../../../packages/db/migrations/0061_task_status_review_step.sql?raw";
import m0062 from "../../../../packages/db/migrations/0062_repair_zero_lead_time.sql?raw";
import m0063 from "../../../../packages/db/migrations/0063_wiki_title_fold.sql?raw";
import m0064 from "../../../../packages/db/migrations/0064_strip_large_activity_diffs.sql?raw";
import m0065 from "../../../../packages/db/migrations/0065_wiki_fts_rowid.sql?raw";
import m0066 from "../../../../packages/db/migrations/0066_repair_status_category.sql?raw";
import m0067 from "../../../../packages/db/migrations/0067_agent_session_credential.sql?raw";
import m0068 from "../../../../packages/db/migrations/0068_issue_link_follows_from.sql?raw";
import m0069 from "../../../../packages/db/migrations/0069_project_epic_auto_close.sql?raw";
import m0070 from "../../../../packages/db/migrations/0070_task_status_backlog.sql?raw";
import m0071 from "../../../../packages/db/migrations/0071_mcp_tool_usage.sql?raw";
import m0072 from "../../../../packages/db/migrations/0072_dor_ready_null_index.sql?raw";
import m0073 from "../../../../packages/db/migrations/0073_retention_indexes.sql?raw";
import m0074 from "../../../../packages/db/migrations/0074_wiki_fts_workspace_scope.sql?raw";
import m0075 from "../../../../packages/db/migrations/0075_drop_mcp_tool_usage.sql?raw";
import m0076 from "../../../../packages/db/migrations/0076_drop_rate_limit.sql?raw";
import m0077 from "../../../../packages/db/migrations/0077_issues_fts_rowid.sql?raw";
import m0078 from "../../../../packages/db/migrations/0078_issues_ws_project_status_idx.sql?raw";
import m0079 from "../../../../packages/db/migrations/0079_issue_labels.sql?raw";
import m0080 from "../../../../packages/db/migrations/0080_issues_open_by_project_idx.sql?raw";
import m0081 from "../../../../packages/db/migrations/0081_issues_open_by_workspace_idx.sql?raw";
import m0082 from "../../../../packages/db/migrations/0082_comment_agent_session.sql?raw";
import m0083 from "../../../../packages/db/migrations/0083_feedback_source_token_hint.sql?raw";
import m0083ProjectColor from "../../../../packages/db/migrations/0083_project_color.sql?raw";
import m0084 from "../../../../packages/db/migrations/0084_issue_assignees.sql?raw";
import m0085 from "../../../../packages/db/migrations/0085_wiki_share_tokens.sql?raw";
import m0086 from "../../../../packages/db/migrations/0086_wiki_project_required.sql?raw";
import m0087 from "../../../../packages/db/migrations/0087_wiki_templates_per_project.sql?raw";
import m0088 from "../../../../packages/db/migrations/0088_project_tags.sql?raw";
import m0089 from "../../../../packages/db/migrations/0089_wiki_project_sweep.sql?raw";
import m0090 from "../../../../packages/db/migrations/0090_issue_rank.sql?raw";
import m0091 from "../../../../packages/db/migrations/0091_sprint_number.sql?raw";
import m0092 from "../../../../packages/db/migrations/0092_feedback_linked_issue_idx.sql?raw";
import m0093 from "../../../../packages/db/migrations/0093_project_views.sql?raw";
import m0094 from "../../../../packages/db/migrations/0094_agent_session_user.sql?raw";
import m0095 from "../../../../packages/db/migrations/0095_user_display_name_source.sql?raw";
import m0096 from "../../../../packages/db/migrations/0096_action_attribution.sql?raw";
import m0097 from "../../../../packages/db/migrations/0097_delegated_project_creation.sql?raw";
import m0098 from "../../../../packages/db/migrations/0098_audit_log_index.sql?raw";
import m0099 from "../../../../packages/db/migrations/0099_credential_limits.sql?raw";
import m0101 from "../../../../packages/db/migrations/0101_sprint_custom_fields.sql?raw";
import m0102 from "../../../../packages/db/migrations/0102_users_email_lower.sql?raw";
import m0103 from "../../../../packages/db/migrations/0103_deployment_admins.sql?raw";
import m0104 from "../../../../packages/db/migrations/0104_deployment_activity.sql?raw";
import m0105 from "../../../../packages/db/migrations/0105_wiki_blocks.sql?raw";
import m0106 from "../../../../packages/db/migrations/0106_feedback_follows_issue_status.sql?raw";
import m0107 from "../../../../packages/db/migrations/0107_wiki_title_aliases.sql?raw";

export const MIGRATIONS = [
	m0000,
	m0001,
	m0002,
	m0003,
	m0004,
	m0005,
	m0006,
	m0007,
	m0008,
	m0009,
	m0010,
	m0011,
	m0012,
	m0013,
	m0014,
	m0015,
	m0016,
	m0017,
	m0018,
	m0019,
	m0020,
	m0021,
	m0022,
	m0023,
	m0024,
	m0025,
	m0026,
	m0027,
	m0028,
	m0029,
	m0030,
	m0031,
	m0032,
	m0033,
	m0034,
	m0035,
	m0036,
	m0037,
	m0038,
	m0039,
	m0040,
	m0041,
	m0042,
	m0043,
	m0044,
	m0045,
	m0046,
	m0047,
	m0048,
	m0049,
	m0050,
	m0051,
	m0052,
	m0053,
	m0054,
	m0055,
	m0056,
	m0057,
	m0058,
	m0059,
	m0060,
	m0061,
	m0062,
	m0063,
	m0064,
	m0065,
	m0066,
	m0067,
	m0068,
	m0069,
	m0070,
	m0071,
	m0072,
	m0073,
	m0074,
	m0075,
	m0076,
	m0077,
	m0078,
	m0079,
	m0080,
	m0081,
	m0082,
	m0083,
	m0083ProjectColor,
	m0084,
	m0085,
	m0086,
	m0087,
	m0088,
	m0089,
	m0090,
	m0091,
	m0092,
	m0093,
	m0094,
	m0095,
	m0096,
	m0097,
	m0098,
	m0099,
	m0101,
	m0102,
	m0103,
	m0104,
	m0105,
	m0106,
	m0107,
];
