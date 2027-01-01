import { Marked } from "marked";

const FRONTMATTER = /^---\n[\s\S]*?\n---(\n|$)/;
export const lexer = new Marked();

export interface SourceBlock {
	src: string;
	/** The newlines and blank lines between this block and the next. */
	gap: string;
}

export interface SourceDoc {
	prefix: string;
	blocks: SourceBlock[];
}

/** Splits LF Markdown into top-level blocks that join back to exactly the same text. */
export function splitBlocks(md: string): SourceDoc {
	let prefix = FRONTMATTER.exec(md)?.[0] ?? "";
	const body = md.slice(prefix.length);
	const blocks: SourceBlock[] = [];
	const gap = (text: string) => {
		const last = blocks.at(-1);
		if (last) last.gap += text;
		else prefix += text;
	};
	const add = (chunk: string) => {
		const src = chunk.replace(/\n+$/, "");
		blocks.push({ src, gap: chunk.slice(src.length) });
	};
	// Text the lexer didn't return as it was, such as a repeated link definition.
	const between = (text: string) => {
		const blank = /^(?:[ \t]*\n)*/.exec(text)?.[0] ?? "";
		const rest = text.slice(blank.length);
		if (!rest.trim()) return gap(text);
		gap(blank);
		add(rest);
	};
	let pos = 0;
	for (const token of lexer.lexer(body)) {
		if (token.type === "space") continue;
		const at = body.indexOf(token.raw, pos);
		if (at < 0) continue;
		between(body.slice(pos, at));
		add(token.raw);
		pos = at + token.raw.length;
	}
	between(body.slice(pos));
	return { prefix, blocks };
}

export const joinBlocks = (doc: SourceDoc) =>
	doc.prefix + doc.blocks.map((b) => b.src + b.gap).join("");

/** Closes a fence or HTML block left open, so it can't swallow what now follows it. */
export function closeOpen(src: string): string {
	const fence = /^ {0,3}(`{3,}|~{3,})/.exec(src)?.[1];
	if (fence) {
		const end = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
		return src
			.split("\n")
			.slice(1)
			.some((line) => end.test(line))
			? src
			: `${src}\n${fence}`;
	}
	if (/^ {0,3}<!--/.test(src)) return src.includes("-->") ? src : `${src}\n-->`;
	const tag = /^ {0,3}<(script|pre|style|textarea)\b/i.exec(src)?.[1];
	if (tag && !new RegExp(`</${tag}>`, "i").test(src)) return `${src}\n</${tag}>`;
	return src;
}
