import { Extension, type JSONContent, mergeAttributes, Node } from "@tiptap/core";
import { Code } from "@tiptap/extension-code";
import Image from "@tiptap/extension-image";
import { BulletList, ListItem, OrderedList, TaskItem, TaskList } from "@tiptap/extension-list";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { Marked, type Tokens } from "marked";
import { renderMd } from "../utils/markdown";

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;
const lexer = new Marked();

export interface SourceBlock {
	src: string;
	gap: string;
}

export interface SourceDoc {
	prefix: string;
	blocks: SourceBlock[];
}

/** Splits Markdown into top-level blocks that join back to exactly the same text. */
export function splitBlocks(markdown: string): SourceDoc {
	const md = markdown.replace(/\r\n/g, "\n");
	let prefix = FRONTMATTER.exec(md)?.[0] ?? "";
	const blocks: SourceBlock[] = [];
	for (const token of lexer.lexer(md.slice(prefix.length))) {
		if (token.type === "space") {
			if (blocks.length) blocks[blocks.length - 1].gap += token.raw;
			else prefix += token.raw;
			continue;
		}
		const src = token.raw.replace(/\n+$/, "");
		blocks.push({ src, gap: token.raw.slice(src.length) });
	}
	return { prefix, blocks };
}

export const joinBlocks = (doc: SourceDoc) =>
	doc.prefix + doc.blocks.map((b) => b.src + b.gap).join("");

export const WikiLink = Node.create({
	name: "wikilink",
	group: "inline",
	inline: true,
	atom: true,
	addAttributes: () => ({ title: { default: "" }, label: { default: null } }),
	parseHTML: () => [{ tag: "span[data-wikilink]" }],
	renderHTML: ({ node, HTMLAttributes }) => [
		"span",
		mergeAttributes(HTMLAttributes, { "data-wikilink": node.attrs.title, class: "spike-wikilink" }),
		node.attrs.label ?? node.attrs.title,
	],
	renderText: ({ node }) => node.attrs.label ?? node.attrs.title,
	markdownTokenName: "wikilink",
	markdownTokenizer: {
		name: "wikilink",
		level: "inline",
		start: (src: string) => src.indexOf("[["),
		tokenize: (src: string) => {
			const m = /^\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]/.exec(src);
			return m ? { type: "wikilink", raw: m[0], title: m[1], label: m[2] ?? null } : undefined;
		},
	},
	parseMarkdown: (token) => ({
		type: "wikilink",
		attrs: { title: token.title, label: token.label },
	}),
	renderMarkdown: (node) =>
		`[[${node.attrs?.title}${node.attrs?.label ? `|${node.attrs.label}` : ""}]]`,
});

/** A block the visual editor can't hold safely: shown rendered, edited as Markdown. */
export const RawBlock = Node.create({
	name: "rawBlock",
	group: "block",
	atom: true,
	defining: true,
	addAttributes: () => ({ src: { default: "" } }),
	parseHTML: () => [{ tag: "div[data-raw-block]" }],
	renderHTML: ({ node }) => ["div", { "data-raw-block": "" }, node.attrs.src],
	renderMarkdown: (node) => node.attrs?.src ?? "",
});

/** A line break in the source that readers see as a space. */
const SoftBreak = Node.create({
	name: "softBreak",
	group: "inline",
	inline: true,
	selectable: false,
	linebreakReplacement: false,
	parseHTML: () => [{ tag: "span[data-soft-break]" }],
	renderHTML: () => ["span", { "data-soft-break": "" }, " "],
	renderText: () => " ",
	renderMarkdown: () => "\n",
});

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

const styleAttrs = {
	loose: { default: false, rendered: false },
	bullet: { default: "-", rendered: false },
};
const listOptions = {
	addAttributes(this: { parent?: () => Record<string, unknown> }) {
		return { ...this.parent?.(), ...styleAttrs };
	},
	renderMarkdown: (
		node: JSONContent,
		h: { renderChildren: (n: JSONContent[], s?: string) => string }
	) => h.renderChildren(node.content ?? [], node.attrs?.loose ? "\n\n" : "\n"),
};

const Item = ListItem.extend({
	renderMarkdown: (node, h, ctx) => {
		const list = ctx.meta?.parentAttrs ?? {};
		const marker =
			ctx.parentType === "orderedList"
				? `${(list.start ?? 1) + (ctx.index ?? 0)}. `
				: `${list.bullet ?? "-"} `;
		const pad = " ".repeat(marker.length);
		const children = node.content ?? [];
		const body = children
			.map((child, i) => {
				const tight = !list.loose && /List$/.test(child.type ?? "");
				return (i ? (tight ? "\n" : "\n\n") : "") + h.renderChildren([child]);
			})
			.join("");
		return marker + body.replace(/\n(?=[^\n])/g, `\n${pad}`);
	},
});

const TOP_LEVEL = [
	"paragraph",
	"heading",
	"bulletList",
	"orderedList",
	"taskList",
	"blockquote",
	"codeBlock",
	"horizontalRule",
	"rawBlock",
];

/** Remembers which source block a node came from. */
const SourceId = Extension.create({
	name: "sourceId",
	addGlobalAttributes: () => [
		{ types: TOP_LEVEL, attributes: { sid: { default: null, rendered: false } } },
	],
});

export const contentExtensions = [
	StarterKit.configure({
		link: { openOnClick: false },
		underline: false,
		trailingNode: false,
		code: false,
		bulletList: false,
		orderedList: false,
		listItem: false,
	}),
	BulletList.extend(listOptions as never),
	OrderedList.extend(listOptions as never),
	Item,
	SoftBreak,
	Image.configure({ inline: true }),
	Code.extend({ excludes: "" }),
	TaskList,
	TaskItem.configure({ nested: true }),
	WikiLink,
	RawBlock,
	SourceId,
];

export const makeManager = () =>
	new MarkdownManager({ marked: new Marked() as never, extensions: contentExtensions });
export { Markdown };

function sameRendering(a: string, b: string, defs: string): boolean {
	const dom = (md: string) => {
		const el = document.createElement("div");
		el.innerHTML = renderMd(md);
		el.normalize();
		return el.innerHTML.replace(/\s+/g, " ").replace(/> </g, "><").trim();
	};
	return dom(`${a}\n\n${defs}`) === dom(`${b}\n\n${defs}`);
}

/** Undoes escaping Markdown doesn't need, keeping each change only if the result reads the same. */
function relax(strict: string, defs: string): string {
	const steps: [RegExp, string][] = [
		[/(\*\*|\*|~~)\n([ >]*)\1/g, "\n$2"],
		[/&amp;/g, "&"],
		[/&lt;/g, "<"],
		[/&gt;/g, ">"],
		[/\\([~_[\]*])/g, "$1"],
		[/\[(https?:\/\/[^\]\s]+)\]\(\1\)/g, "$1"],
		[/\[([^\]\s]+@[^\]\s]+)\]\(mailto:\1\)/g, "$1"],
	];
	return steps.reduce((md, [from, to]) => {
		const next = md.replace(from, to);
		return next !== md && sameRendering(md, next, defs) ? next : md;
	}, strict);
}

const serializeOne = (manager: MarkdownManager, node: JSONContent, defs: string) =>
	relax(manager.serialize({ type: "doc", content: [node] }).replace(/^\n+|\s+$/g, ""), defs);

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

export type RawReason = "unsupported" | "changes meaning" | null;

export function parseBlock(
	manager: MarkdownManager,
	schema: Schema,
	src: string,
	defs: string
): { node: JSONContent; out: string; raw: RawReason; error?: string } {
	const raw = (reason: RawReason, out = src, error?: string) => ({
		node: { type: "rawBlock", attrs: { src } },
		out,
		raw: reason,
		error,
	});
	if (/^(```|~~~)\s*mermaid\b/.test(src)) return raw("unsupported");
	try {
		const content = (manager.parse(src).content ?? []).map(withSoftBreaks);
		if (content.length !== 1) return raw("unsupported");
		const [token] = lexer.lexer(src);
		if (token.type === "list") copyListStyle(content[0], token as Tokens.List);
		schema.nodeFromJSON({ type: "doc", content }).check();
		const out = serializeOne(manager, content[0], defs);
		return out === src || sameRendering(src, out, defs)
			? { node: content[0], out, raw: null }
			: raw("changes meaning", out);
	} catch (e) {
		return raw("unsupported", src, String(e));
	}
}

export class PageSource {
	private originals: PMNode[] = [];
	private defs: string;
	readonly source: SourceDoc;
	readonly json: JSONContent;
	readonly report: { src: string; out: string; raw: RawReason; error?: string }[];

	constructor(
		private manager: MarkdownManager,
		schema: Schema,
		markdown: string
	) {
		this.source = splitBlocks(markdown);
		this.defs = this.source.blocks
			.filter((b) => /^ {0,3}\[[^\]]+\]:/.test(b.src))
			.map((b) => b.src)
			.join("\n");
		const parsed = this.source.blocks.map((b) => parseBlock(manager, schema, b.src, this.defs));
		this.report = parsed.map((p, i) => ({
			src: this.source.blocks[i].src,
			out: p.out,
			raw: p.raw,
			error: p.error,
		}));
		const content = parsed.map((p, i) => ({ ...p.node, attrs: { ...p.node.attrs, sid: i } }));
		this.originals = content.map((n) => schema.nodeFromJSON(n));
		this.json = { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
	}

	toMarkdown(doc: PMNode): string {
		const { blocks, prefix } = this.source;
		const nodes: PMNode[] = [];
		doc.forEach((n) => {
			if (n.type.name !== "paragraph" || n.content.size > 0) nodes.push(n);
		});
		const kept = nodes.map((n) => {
			const sid = n.attrs.sid as number | null;
			return sid !== null && this.originals[sid]?.eq(n) ? sid : null;
		});
		let out = prefix;
		nodes.forEach((n, i) => {
			const sid = kept[i];
			out += sid !== null ? blocks[sid].src : serializeOne(this.manager, n.toJSON(), this.defs);
			if (i === nodes.length - 1) return;
			const neighbours = sid !== null && kept[i + 1] === sid + 1;
			out += neighbours ? blocks[sid].gap : "\n\n";
		});
		return out + (blocks.at(-1)?.gap ?? "");
	}
}
