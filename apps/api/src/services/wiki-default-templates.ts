import { newSearchRowid } from "../lib/search-rowid";
import { foldWikiTitle } from "./wiki-links";

const DEFAULT_WIKI_TEMPLATES: Array<{ slug: string; title: string; type: string; body: string }> = [
	{
		slug: "templates-runbook",
		title: "Runbook Template",
		type: "runbook",
		body: [
			"# Runbook: [Title]",
			"",
			"## Purpose",
			"",
			"What this runbook is for and when to use it.",
			"",
			"## Preconditions",
			"",
			"-",
			"",
			"## Steps",
			"",
			"1.",
			"2.",
			"3.",
			"",
			"## Rollback",
			"",
			"## Verification",
			"",
		].join("\n"),
	},
	{
		slug: "templates-adr",
		title: "ADR Template",
		type: "adr",
		body: [
			"# ADR NNNN: [Title]",
			"",
			"## Status",
			"",
			"Proposed",
			"",
			"## Context",
			"",
			"## Decision",
			"",
			"## Consequences",
			"",
		].join("\n"),
	},
	{
		slug: "templates-spec",
		title: "Spec Template",
		type: "spec",
		body: [
			"# [Feature] Spec",
			"",
			"## Problem",
			"",
			"## Goals",
			"",
			"## Non-goals",
			"",
			"## Design",
			"",
			"## Open questions",
			"",
		].join("\n"),
	},
];

// PROJ-491 (R9), PROJ-309: seeds every project's own built-in templates under a "Templates" page.
export function defaultWikiTemplateStatements(
	db: D1Database,
	workspaceId: string,
	project: Readonly<{ id: string; key: string }>,
	userId: string
): D1PreparedStatement[] {
	const now = Math.floor(Date.now() / 1000);
	const keyed = `-${project.key.toLowerCase()}`;
	const fallback = `${keyed}-${project.id.slice(0, 8).toLowerCase()}`;
	const familyTaken = (sfx: string) =>
		`EXISTS (SELECT 1 FROM wiki_pages WHERE workspace_id = ?1 AND deleted_at IS NULL AND project_id IS NOT ?2
			AND slug IN ('page-templates' || ${sfx}, 'templates-runbook' || ${sfx}, 'templates-adr' || ${sfx}, 'templates-spec' || ${sfx}))`;
	const insertPage = `WITH fam(sfx) AS (SELECT CASE
			WHEN NOT ${familyTaken("''")} THEN ''
			WHEN NOT ${familyTaken("?14")} THEN ?14
			ELSE ?15 END)
		INSERT INTO wiki_pages (id, search_rowid, workspace_id, project_id, slug, title, title_fold,
			content, parent_id, created_by_id, updated_by_id, created_at, updated_at, tags, owners, type, status, is_template)
		SELECT ?3, ?4, ?1, ?2, ?5 || fam.sfx, ?6, ?7, ?8,
			(SELECT id FROM wiki_pages WHERE workspace_id = ?1 AND project_id = ?2 AND deleted_at IS NULL
				AND slug = 'page-templates' || fam.sfx),
			?9, ?9, ?10, ?10, '[]', '[]', ?11, ?12, ?13
		FROM fam
		WHERE NOT EXISTS (SELECT 1 FROM wiki_pages WHERE workspace_id = ?1 AND slug = ?5 || fam.sfx AND deleted_at IS NULL)`;
	const page = (
		id: string,
		slug: string,
		title: string,
		content: string,
		type: string | null,
		isTemplate: boolean
	) =>
		db
			.prepare(insertPage)
			.bind(
				workspaceId,
				project.id,
				id,
				newSearchRowid(),
				slug,
				title,
				foldWikiTitle(title),
				content,
				userId,
				now,
				type,
				type ? "draft" : null,
				isTemplate ? 1 : 0,
				keyed,
				fallback
			);

	const parentId = crypto.randomUUID();
	return [
		page(parentId, "page-templates", "Templates", "", null, false),
		db
			.prepare(
				`INSERT INTO wiki_fts (rowid, page_id, workspace_id, title, content, tags)
				 SELECT search_rowid, id, workspace_id, title, content, '' FROM wiki_pages WHERE id = ?`
			)
			.bind(parentId),
		...DEFAULT_WIKI_TEMPLATES.map((t) =>
			page(
				crypto.randomUUID(),
				t.slug,
				t.title,
				`---\ntype: ${t.type}\nstatus: draft\ntemplate: true\n---\n${t.body}`,
				t.type,
				true
			)
		),
	];
}
