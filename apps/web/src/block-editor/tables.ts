import type { JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";

export type Inline = (content: JSONContent[]) => string;

// A table drops one backslash before a pipe, even in code, so backticks can't hold an odd number.
const ODD_PIPE = /(?<!\\)(?:\\\\)*\\\|/;

/** Code as `<code>`, where Markdown escapes work. Web and email addresses are kept from linking. */
function htmlCode(text: string, inline: Inline) {
	// The serializer trims a paragraph, but spaces inside code are part of it.
	const [, lead, body, tail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) as RegExpExecArray;
	const escaped = inline([{ type: "text", text: body }])
		.replace(/:\/\//g, "\\://")
		.replace(/(www)\./gi, "$1\\.")
		.replace(/@/g, "\\@")
		.replace(/</g, "&lt;");
	return `<code>${lead}${escaped}${tail}</code>`;
}

function written(content: JSONContent[], inline: Inline): string {
	const held: string[] = [];
	const nodes = content.map((node) => {
		const marks = node.marks?.filter((m) => m.type !== "code");
		if (!node.marks?.some((m) => m.type === "code") || !ODD_PIPE.test(node.text ?? "")) return node;
		const at = held.push(htmlCode(node.text as string, inline)) - 1;
		return { ...node, text: `\uE000${at}\uE000`, marks };
	});
	return inline(nodes).replace(/\uE000(\d+)\uE000/g, (_all, at) => held[Number(at)]);
}

/** One cell's text. A line break is `<br>`, and every pipe is escaped. */
function cell(node: JSONContent, inline: Inline): string {
	const lines: JSONContent[][] = [[]];
	for (const child of node.content?.[0]?.content ?? []) {
		if (child.type === "hardBreak") lines.push([]);
		else lines.at(-1)?.push(child);
	}
	return lines
		.map((line) => (line.length ? written(line, inline) : ""))
		.join("<br>")
		.replace(/(?<!\\)((?:\\\\)*)\|/g, "$1\\|");
}

const line = (cells: string[]) => `| ${cells.join(" | ")} |`;

const row = (node: JSONContent, inline: Inline) =>
	line((node.content ?? []).map((c) => cell(c, inline)));

const RULES: Record<string, string> = { left: ":---", center: ":---:", right: "---:" };

const delimiter = (header: JSONContent) =>
	line((header.content ?? []).map((c) => RULES[c.attrs?.align] ?? "---"));

const aligns = (header: PMNode) => header.content.content.map((c) => c.attrs.align).join();

/**
 * A table as Markdown. Given the table it was opened from, rows that haven't changed, and the
 * delimiter line while the columns haven't, are copied from its source.
 */
export function tableMarkdown(
	node: PMNode,
	inline: Inline,
	from?: { node: PMNode; src: string },
	/** Rows already written, so that typing in a long table rewrites one row. */
	cache = new WeakMap<PMNode, string>()
): string {
	const written = from?.src.split("\n") ?? [];
	const rows = node.content.content.map((r) => {
		const at = r.attrs.line as number | null;
		// The source has the delimiter line between the header and the first row.
		if (at !== null && from && from.node.maybeChild(at) && r.eq(from.node.child(at)))
			return written[at && at + 1];
		let text = cache.get(r);
		if (text === undefined) {
			text = row(r.toJSON(), inline);
			cache.set(r, text);
		}
		return text;
	});
	const sameColumns = from && aligns(node.child(0)) === aligns(from.node.child(0));
	rows.splice(1, 0, sameColumns ? written[1] : delimiter(node.child(0).toJSON()));
	return rows.join("\n");
}

/** Cells on one source line, counting those the reader never sees. */
const cellCount = (text: string) =>
	text
		.trim()
		.replace(/^\||(?<!\\)\|$/g, "")
		.split(/(?<!\\)\|/).length;

/** Whether a row has more cells than the header: rewriting it would drop them. */
export function hasHiddenCells(src: string): boolean {
	const [header, , ...rows] = src.split("\n");
	return rows.some((text) => cellCount(text) > cellCount(header));
}
