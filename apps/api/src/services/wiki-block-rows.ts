// The wiki_blocks rows of a page. Nothing reads them to show a page: wiki_pages.content
// stays the page. A later feature that does read them must check they join to it, because
// an older version of the app can save the page without them.

import type { ServiceCtx } from "./types";
import { type BlockRow, planBlockWrites, splitBlocks } from "./wiki-blocks";

const MAX_PARAM_BYTES = 1_000_000;
// D1's largest value: a single block over MAX_PARAM_BYTES goes alone, up to this.
const MAX_VALUE_BYTES = 2_000_000;

const encoder = new TextEncoder();

/** The rows as JSON arrays small enough to bind, or null if one row can't be bound. */
function jsonParams(rows: readonly unknown[]): string[] | null {
	const params: string[] = [];
	let part: string[] = [];
	let size = 2;
	for (const row of rows) {
		const json = JSON.stringify(row);
		const bytes = encoder.encode(json).length + 1;
		if (bytes + 2 > MAX_VALUE_BYTES) return null;
		if (size + bytes > MAX_PARAM_BYTES && part.length) {
			params.push(`[${part.join(",")}]`);
			part = [];
			size = 2;
		}
		part.push(json);
		size += bytes;
	}
	if (part.length) params.push(`[${part.join(",")}]`);
	return params;
}

const asParams = (rows: readonly BlockRow[]) =>
	jsonParams(rows.map((r) => [r.id, r.ord, r.type, r.markdown, r.gap]));

function deleteAllStatement(ctx: ServiceCtx, pageId: string): D1PreparedStatement {
	return ctx.db
		.prepare("DELETE FROM wiki_blocks WHERE page_id = ? AND workspace_id = ?")
		.bind(pageId, ctx.workspaceId);
}

function writeStatements(
	ctx: ServiceCtx,
	pageId: string,
	rows: readonly BlockRow[],
	content: string,
	now: number
): D1PreparedStatement[] | null {
	const blocks = splitBlocks(content);
	if (!blocks) return null;
	const { insert, update, remove } = planBlockWrites(rows, blocks);
	const inserts = asParams(insert);
	const updates = asParams(update);
	const removes = jsonParams(remove);
	if (!inserts || !updates || !removes) return null;
	// The + keeps SQLite on the primary key: searching by page would instead scan the
	// JSON once for every row of the page.
	return [
		...removes.map((json) =>
			ctx.db
				.prepare(
					`DELETE FROM wiki_blocks WHERE id IN (SELECT value FROM json_each(?1))
					 AND +page_id = ?2 AND +workspace_id = ?3`
				)
				.bind(json, pageId, ctx.workspaceId)
		),
		...updates.map((json) =>
			ctx.db
				.prepare(
					`UPDATE wiki_blocks SET ord = j.value->>1, type = j.value->>2,
					   markdown = j.value->>3, gap = j.value->>4, updated_by = ?4, updated_at = ?5
					 FROM json_each(?1) AS j
					 WHERE wiki_blocks.id = j.value->>0
					   AND +wiki_blocks.page_id = ?2 AND +wiki_blocks.workspace_id = ?3`
				)
				.bind(json, pageId, ctx.workspaceId, ctx.userId, now)
		),
		...inserts.map((json) =>
			ctx.db
				.prepare(
					`INSERT INTO wiki_blocks
					   (id, workspace_id, page_id, ord, type, markdown, gap, updated_by, updated_at)
					 SELECT value->>0, ?3, ?2, value->>1, value->>2, value->>3, value->>4, ?4, ?5
					 FROM json_each(?1)`
				)
				.bind(json, pageId, ctx.workspaceId, ctx.userId, now)
		),
	];
}

/**
 * The statements that bring a page's rows in line with `content`, for the same guarded
 * batch as the page write. Call it after reading the page: the write guard then proves
 * the rows read here are still the ones being changed. A page that can't be stored as
 * blocks still saves; its rows are dropped.
 */
export async function buildWikiBlockStatements(
	ctx: ServiceCtx,
	pageId: string,
	content: string,
	now: number,
	options: { isNewPage?: boolean } = {}
): Promise<D1PreparedStatement[]> {
	const rows = options.isNewPage
		? []
		: (
				await ctx.db
					.prepare(
						`SELECT id, ord, type, markdown, gap FROM wiki_blocks
						 WHERE page_id = ? AND workspace_id = ? ORDER BY ord`
					)
					.bind(pageId, ctx.workspaceId)
					.all<BlockRow>()
			).results;
	let statements: D1PreparedStatement[] | null = null;
	try {
		statements = writeStatements(ctx, pageId, rows, content, now);
	} catch {
		// Deeply nested Markdown overflows the parser's stack; the page must still save.
	}
	if (statements) return statements;
	// The page id only: an error message could quote the page.
	console.warn("wiki page not stored as blocks", { pageId });
	return [deleteAllStatement(ctx, pageId)];
}
