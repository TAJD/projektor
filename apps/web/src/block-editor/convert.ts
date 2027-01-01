import type { JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { Marked, type Token, type Tokens } from "marked";
import { renderMd } from "../utils/markdown";
import { lexer } from "./blocks";
import { contentExtensions } from "./schema";
import { hasHiddenCells, type Inline, tableMarkdown } from "./tables";

export const makeManager = () =>
	new MarkdownManager({ marked: new Marked() as never, extensions: contentExtensions() });

function sameRendering(a: string, b: string, defs: string, cards = true): boolean {
	// DOMParser is inert: comparing must not load images.
	const dom = (md: string) => {
		const body = new DOMParser().parseFromString(renderMd(`${md}\n\n${defs}`), "text/html").body;
		// A lone address renders as a card; as far as escaping goes it is still that link.
		if (!cards)
			for (const card of body.querySelectorAll(".link-card")) card.replaceWith(...card.childNodes);
		body.normalize();
		return body.innerHTML
			.replace(/\s+/g, " ")
			.replace(/> </g, "><")
			.replace(/ (?=<\/(p|li|h[1-6])>)/g, "")
			.trim();
	};
	return dom(a) === dom(b);
}

const UNESCAPE: [RegExp, string][] = [
	[/(\*\*|\*|~~)\n([ >]*)\1/g, "\n$2"],
	[/&amp;/g, "&"],
	[/&lt;/g, "<"],
	[/&gt;/g, ">"],
	[/\\([~_[\]*])/g, "$1"],
	[/\[(https?:\/\/[^\]\s]+)\]\(\1\)/g, "$1"],
	[/\[([^\]\s]+@[^\]\s]+)\]\(mailto:\1\)/g, "$1"],
];

// Unescaping this changes what readers see, so relax() would leave the quote a plain one.
const ESCAPED_CALLOUT = /^(> ?)\\\[!(note|tip|important|warning|caution)\\?\](?=[ \t]*(\n|$))/i;

/** Undoes escaping Markdown doesn't need, as long as the result reads the same. */
function relax(strict: string, defs: string, lead = ""): string {
	const all = UNESCAPE.reduce((md, [from, to]) => md.replace(from, to), strict);
	const same = (a: string, b: string) => sameRendering(lead + a, lead + b, defs, false);
	if (all === strict || same(strict, all)) return all;
	return UNESCAPE.reduce((md, [from, to]) => {
		const next = md.replace(from, to);
		return next !== md && same(md, next) ? next : md;
	}, strict);
}

export const serialize = (
	manager: MarkdownManager,
	node: JSONContent,
	defs: string,
	lead?: string
) =>
	relax(
		manager
			.serialize({ type: "doc", content: [node] })
			.replace(/^\n+|\s+$/g, "")
			.replace(ESCAPED_CALLOUT, "$1[!$2]"),
		defs,
		lead
	);

/** Tables are written row by row; everything else goes through the serializer whole. */
export function writeBlock(
	manager: MarkdownManager,
	node: PMNode,
	defs: string,
	from?: { node: PMNode; src: string },
	rows?: WeakMap<PMNode, string>
): string {
	if (node.type.name !== "table") return serialize(manager, node.toJSON(), defs);
	// A cell's text is read mid-line, so it is compared that way.
	const inline: Inline = (content) =>
		serialize(manager, { type: "paragraph", attrs: { inCell: true }, content }, defs, "x ");
	return tableMarkdown(node, inline, from?.node.type === node.type ? from : undefined, rows);
}

function withSoftBreaks(node: JSONContent): JSONContent {
	if (node.type === "codeBlock" || !node.content) return node;
	const content = node.content.flatMap((child): JSONContent[] => {
		if (child.type !== "text" || !child.text?.includes("\n")) return [withSoftBreaks(child)];
		return child.text
			.split(/\n[ \t]*/)
			.flatMap((text, i) => [
				...(i ? [{ type: "softBreak", marks: child.marks }] : []),
				...(text ? [{ ...child, text }] : []),
			]);
	});
	return { ...node, content };
}

function copyListStyle(list: JSONContent, token: Tokens.List) {
	list.attrs = { ...list.attrs, loose: token.loose, bullet: token.raw.trimStart()[0] };
	list.content?.forEach((item, i) => {
		const nested = item.content?.filter((n) => n.type?.endsWith("List")) ?? [];
		const tokens = token.items[i]?.tokens.filter((t) => t.type === "list") ?? [];
		nested.forEach((n, k) => {
			if (tokens[k]) copyListStyle(n, tokens[k] as Tokens.List);
		});
	});
}

function needsMarkdown(tokens: Token[], src: string): boolean {
	const table = tokens[0]?.type === "table" ? tokens[0] : null;
	if (table && hasHiddenCells(src)) return true;
	let found = false;
	lexer.walkTokens(tokens, (t) => {
		// Rewriting would drop HTML, including comments nobody sees. A cell's <br> is kept.
		if (t.type === "html" && !(table && /^<(br\s*\/?|\/?code)>$/i.test(t.raw))) found = true;
		if (t.type === "table" && t !== table) found = true;
		if (t.type === "code" && t.lang?.startsWith("mermaid")) found = true;
	});
	return found;
}

/** The node a source block opens as: a visual one, or the Markdown itself. */
export function parseBlock(
	manager: MarkdownManager,
	schema: Schema,
	src: string,
	defs: string
): JSONContent {
	const raw = { type: "rawBlock", attrs: { src } };
	const tokens = lexer.lexer(src);
	if (needsMarkdown(tokens, src)) return raw;
	try {
		const content = (manager.parse(src).content ?? []).map(withSoftBreaks);
		if (content.length !== 1) return raw;
		const [node] = content;
		if (tokens[0].type === "list") copyListStyle(node, tokens[0] as Tokens.List);
		// Remembers each row's source line.
		if (node.type === "table")
			node.content = node.content?.map((row, line) => ({ ...row, attrs: { line } }));
		const doc = schema.nodeFromJSON({ type: "doc", content });
		doc.check();
		const out = writeBlock(manager, doc.child(0), defs);
		return out === src || sameRendering(src, out, defs) ? node : raw;
	} catch {
		// The parser or schema can't hold it.
		return raw;
	}
}
