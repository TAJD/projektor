import type { JSONContent } from "@tiptap/core";
import type { MarkdownManager } from "@tiptap/markdown";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { closeOpen, type SourceDoc, splitBlocks } from "./blocks";
import { makeManager, parseBlock, writeBlock } from "./convert";

/** A page's Markdown, remembering each block's original text. */
export class PageSource {
	private manager: MarkdownManager = makeManager();
	private source: SourceDoc;
	private originals: PMNode[];
	private written = new WeakMap<PMNode, string>();
	private defs: string;
	readonly json: JSONContent;

	constructor(
		schema: Schema,
		private markdown: string
	) {
		this.source = splitBlocks(markdown.replace(/\r\n?/g, "\n"));
		this.defs = definitions(this.source.blocks);
		const content = this.source.blocks.map((b, sid) => {
			const node = parseBlock(this.manager, schema, b.src, this.defs);
			return { ...node, attrs: { ...node.attrs, sid } };
		});
		this.originals = content.map((n) => schema.nodeFromJSON(n));
		this.json = { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
	}

	/** Pasted Markdown as blocks, split and checked as a page is on opening. */
	blocksFrom(schema: Schema, markdown: string): PMNode[] {
		const { prefix, blocks } = splitBlocks(markdown.replace(/\r\n?/g, "\n"));
		const defs = `${this.defs}\n${definitions(blocks)}`.trim();
		const content = blocks.map((b) => parseBlock(this.manager, schema, b.src, defs));
		// Frontmatter only means something at the top of a page; keep it as it was.
		if (prefix.trim()) content.unshift({ type: "rawBlock", attrs: { src: prefix.trim() } });
		return content.map((n) => schema.nodeFromJSON(n));
	}

	/** The original text while nothing differs; otherwise LF, rewriting only changed blocks. */
	toMarkdown(doc: PMNode): string {
		const { blocks, prefix } = this.source;
		const nodes: PMNode[] = [];
		doc.forEach((n) => {
			if (n.type.name !== "paragraph" || n.content.size > 0) nodes.push(n);
		});
		const kept = nodes.map((n) => this.originals[n.attrs.sid]?.eq(n) === true);
		if (nodes.length === blocks.length && nodes.every((n, i) => kept[i] && n.attrs.sid === i))
			return this.markdown;

		const texts = nodes.map((n, i) => {
			const text = kept[i] ? blocks[n.attrs.sid].src : this.rewrite(n);
			return i === nodes.length - 1 ? text : closeOpen(text);
		});
		let out = prefix && nodes.length && !prefix.endsWith("\n") ? `${prefix}\n` : prefix;
		texts.forEach((text, i) => {
			out += text;
			if (i === texts.length - 1) return;
			const sid = nodes[i].attrs.sid as number | null;
			const neighbours = sid !== null && nodes[i + 1].attrs.sid === sid + 1;
			const gap = neighbours ? blocks[sid].gap : "\n\n";
			// An edited block keeps its spacing only if the two still read as two blocks.
			const safe = (kept[i] && kept[i + 1]) || staysApart(text, gap, texts[i + 1]);
			out += safe ? gap : "\n\n";
		});
		return out + (blocks.at(-1)?.gap ?? "");
	}

	private rewrite(node: PMNode): string {
		let text = this.written.get(node);
		if (text === undefined) {
			const { sid } = node.attrs;
			const from = sid === null ? undefined : this.originals[sid];
			text = writeBlock(
				this.manager,
				node,
				this.defs,
				from && { node: from, src: this.source.blocks[sid].src },
				this.written
			);
			this.written.set(node, text);
		}
		return text;
	}
}

const definitions = (blocks: SourceDoc["blocks"]) =>
	blocks
		.filter((b) => /^ {0,3}\[[^\]]+\]:/.test(b.src))
		.map((b) => b.src)
		.join("\n");

function staysApart(a: string, gap: string, b: string): boolean {
	if (gap.includes("\n\n")) return true;
	const { blocks } = splitBlocks(a + gap + b);
	return blocks.length === 2 && blocks[0].src === a && blocks[1].src === b;
}
