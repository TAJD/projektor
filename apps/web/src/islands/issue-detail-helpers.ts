import { formatNumber, type MessageKey, t } from "../i18n";
import { formatDate as formatDateLocale, formatRelative } from "../lib/date";
import type { AssigneeRef, CustomFieldValue, TaskStatus } from "./board-utils";

export type { AssigneeRef, CustomFieldValue, TaskStatus };

export interface IssueLink {
	id: string;
	type: "blocks" | "blocked_by" | "relates_to" | "duplicates" | "follows_from" | "followed_by";
	linkedIssueId: string;
	linkedIssueTitle: string;
	linkedIssueNumber: number;
	linkedIssueProjectKey: string;
	linkedIssueStatusCategory: string;
	createdById: string;
	createdAt: number;
}

export interface Attachment {
	id: string;
	kind: "file" | "wiki_ref" | "url";
	filename: string;
	contentType: string;
	size: number;
	url: string | null;
	createdAt: number;
	wikiPage: { id: string; title: string; url: string } | null;
}

export interface IssueData {
	id: string;
	number: number;
	title: string;
	body: string | null;
	priority: string;
	assignee_id: string | null;
	assignee_name: string | null;
	// Multiple assignees (Dec 2026): the full set, in display order. Optional
	// because older rows only carry assignee_id/_name — see issueAssignees().
	assignees?: AssigneeRef[];
	parent_id: string | null;
	project_id?: string | null;
	project_key: string | null;
	project_name: string | null;
	type_id: string | null;
	type_key: string | null;
	type_name: string | null;
	status_id: string | null;
	status_key: string | null;
	status_name: string | null;
	status_category: string | null;
	sprint_id?: string | null;
	created_at: number;
	updated_at: number;
	customFields: CustomFieldValue[];
	rollup?: { total: number; done: number; remaining: number; byStatus: Record<string, number> };
	labels?: string[];
	tags?: IssueTagRef[];
	feedback?: IssueFeedbackData;
}

export interface IssueFeedbackItem {
	id: string;
	projectId: string;
	rating: number | null;
	ratingScale: string | null;
	body: string | null;
	bodyTruncated?: true;
	submitterLabel?: string | null;
	appVersion: string | null;
	sourceName: string | null;
	status: string;
	createdAt: number;
}

export interface IssueFeedbackData {
	total: number;
	items: IssueFeedbackItem[];
}

export interface IssueTagRef {
	id: string;
	name: string;
	color: string | null;
}

/** The issue's tag names; `labels` covers a payload that predates `tags`. */
export function issueTagNames(issue: Pick<IssueData, "labels" | "tags">): string[] {
	return issue.tags?.map((t) => t.name) ?? issue.labels ?? [];
}

/** A sprint option for the issue Sprint selector (id + name + status). */
export interface SprintOption {
	id: string;
	name: string;
	status: string;
}

export interface Comment {
	id: string;
	body: string;
	author_id: string;
	author_name: string;
	author_email: string;
	author_kind?: "human" | "agent" | null;
	agent_name?: string;
	agent_session_id?: string;
	created_at: number;
}

export interface CommentAttribution {
	primary: string;
	onBehalfOf: string | null;
}

/**
 * Format who wrote a comment while keeping the human account visible.
 * Historical rows (`author_kind` null/absent) preserve the account name without guessing.
 */
export function formatCommentAttribution(
	comment: Pick<Comment, "author_name" | "author_email" | "author_kind" | "agent_name">,
	agentFallback: string
): CommentAttribution {
	const person = comment.author_name || comment.author_email;
	if (comment.author_kind === "agent") {
		const actor = comment.agent_name?.trim() || agentFallback;
		return { primary: actor, onBehalfOf: person };
	}
	return { primary: person, onBehalfOf: null };
}

export interface Member {
	id: string;
	name: string | null;
	email: string;
}

export interface TaskType {
	id: string;
	key: string;
	name: string;
}

export const PRIORITY_COLORS: Record<string, { bg: string; text: string }> = {
	urgent: { bg: "var(--priority-urgent-bg)", text: "var(--priority-urgent-text)" },
	high: { bg: "var(--priority-high-bg)", text: "var(--priority-high-text)" },
	medium: { bg: "var(--priority-medium-bg)", text: "var(--priority-medium-text)" },
	low: { bg: "var(--priority-low-bg)", text: "var(--priority-low-text)" },
	none: { bg: "var(--priority-none-bg)", text: "var(--priority-none-text)" },
};

export const LINK_TYPE_LABELS: Record<string, string> = {
	get blocks() {
		return t("shared.linkType.blocks");
	},
	get blocked_by() {
		return t("shared.linkType.blockedBy");
	},
	get relates_to() {
		return t("shared.linkType.relatesTo");
	},
	get duplicates() {
		return t("shared.linkType.duplicates");
	},
	get follows_from() {
		return t("shared.linkType.followsFrom");
	},
	get followed_by() {
		return t("shared.linkType.followedBy");
	},
};

export const LINK_TYPE_OPTIONS = [
	{
		value: "relates_to",
		get label() {
			return t("shared.linkType.relatesTo");
		},
	},
	{
		value: "blocks",
		get label() {
			return t("shared.linkType.blocks");
		},
	},
	{
		value: "blocked_by",
		get label() {
			return t("shared.linkType.blockedBy");
		},
	},
	{
		value: "duplicates",
		get label() {
			return t("shared.linkType.duplicates");
		},
	},
	{
		value: "follows_from",
		get label() {
			return t("shared.linkType.followsFrom");
		},
	},
];

const PRIORITY_KEYS: Record<string, MessageKey> = {
	urgent: "shared.priority.urgent",
	high: "shared.priority.high",
	medium: "shared.priority.medium",
	low: "shared.priority.low",
	none: "shared.priority.noPriority",
};

const PRIORITY_OPTION_KEYS: Record<string, MessageKey> = {
	urgent: "shared.priorityOption.urgent",
	high: "shared.priorityOption.high",
	medium: "shared.priorityOption.medium",
	low: "shared.priorityOption.low",
	none: "shared.priorityOption.none",
};

/** User-facing priority label; unknown values pass through as stored. */
export function priorityLabel(value: string): string {
	const key = PRIORITY_KEYS[value];
	return key ? t(key) : value;
}

/** Compact lowercase variant used by inline meta/detail rows. */
export function priorityOptionLabel(value: string): string {
	const key = PRIORITY_OPTION_KEYS[value];
	return key ? t(key) : value;
}

export function formatDate(unixSeconds: number): string {
	return formatDateLocale(unixSeconds, {
		month: "short",
		day: "numeric",
		year: "numeric",
	});
}

export { formatRelative as relativeTime };

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) {
		return `${formatNumber(bytes / 1024, {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		})} KB`;
	}
	return `${formatNumber(bytes / (1024 * 1024), {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
	})} MB`;
}
