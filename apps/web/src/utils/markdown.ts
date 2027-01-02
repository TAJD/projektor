import DOMPurify from "dompurify";
import { Marked, marked, type Tokens } from "marked";
import type { EditorMessageKey } from "../block-editor/messages";

function escapeHtml(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const renderer = new marked.Renderer();

// PROJ-605: giving `.prose table` itself `display: block; overflow-x: auto` (the
// PROJ-603 fix) makes the *table* the block box that Typography's `width: 100%`
// sizes, while the anonymous table-formatting box inside it shrink-wraps to
// content — so a narrow table no longer spans the container. Wrapping the table
// in a real scroll div instead keeps the table itself `display: table` (full
// width, normal table layout) and puts the scroll boundary on the wrapper.
const defaultTable = renderer.table.bind(renderer);
renderer.table = (token: Tokens.Table) => `<div class="table-scroll">${defaultTable(token)}</div>`;

// A label, so that the wiki can give an enabled box a larger target than it looks.
renderer.checkbox = ({ checked }: Tokens.Checkbox) =>
	`<label class="task-hit"><input class="task-box" ${checked ? 'checked="" ' : ""}disabled="" type="checkbox"></label> `;

interface BlockType {
	name: "diagram" | "linkCard" | "callout" | "code";
	/** The token's plain-text form, or null when it is not this block. */
	match: (token: Tokens.Generic) => string | null;
	/** What the sanitized page holds, readable before or without `draw`. */
	html: (text: string, plain: () => string) => string;
	/** Fills the block in for every reader, so it must not need a signed-in user. */
	draw?: (container: Element) => Promise<void>;
}

// Loaded only where there is code, as this chunk is on pages that have none.
async function drawCodeBlocks(container: Element): Promise<void> {
	if (!container.querySelector("pre > code")) return;
	try {
		await (await import("./code-blocks")).drawCodeBlocks(container);
	} catch (err) {
		console.warn("No copy button", err);
	}
}

/** The blocks a page can contain beyond plain Markdown. */
const BLOCKS: BlockType[] = [
	{
		name: "diagram",
		match: (token) => (token.type === "code" && token.lang === "mermaid" ? token.text : null),
		html: (source) => `<pre class="mermaid">${escapeHtml(source)}</pre>`,
		draw: renderMermaidDiagrams,
	},
	// PROJ-1036: a paragraph that is nothing but a bare URL. hydrateLinkCards() turns it into a
	// card; the views with a session call that themselves, as the lookup needs one.
	{
		name: "linkCard",
		match: (token) => (token.type === "paragraph" ? bareUrlOf(token as Tokens.Paragraph) : null),
		html: (href, plain) =>
			`<div class="link-card" data-link-card="${escapeHtml(href).replace(/"/g, "&quot;")}">${plain()}</div>`,
	},
	// GitHub's syntax: a quote whose first line is only [!NOTE] and the like.
	{
		name: "callout",
		match: (token) =>
			token.type === "blockquote" ? (CALLOUT.exec(token.text)?.[1].toLowerCase() ?? null) : null,
		html: (kind, plain) => calloutHtml(kind as CalloutKind, plain()),
	},
	{
		name: "code",
		match: (token) => (token.type === "code" ? token.text : null),
		html: (_, plain) => plain(),
		draw: drawCodeBlocks,
	},
];

const CALLOUT = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;
type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

function calloutHtml(kind: CalloutKind, quote: string): string {
	const opening = /^<blockquote>\n<p>\[!\w+\][ \t]*(?:<br>)?\n?/;
	// A marker that Markdown read as something else, such as a heading, stays a quote.
	if (!opening.test(quote)) return quote;
	const body = quote
		.replace(opening, "<p>")
		.replace(/^<p><\/p>\n?/, "")
		.replace(/<\/blockquote>\n?$/, "");
	const key = `ui.callout.${kind}` as const;
	// Not imported: mermaid loads this chunk, and would then pull the i18n runtime in with it.
	// data-i18n lets a language change relabel a page that is already drawn.
	const label = window.__projektorI18n?.t(key) ?? kind[0].toUpperCase() + kind.slice(1);
	return `<div class="callout callout-${kind}" role="note"><p class="callout-title" data-i18n="${key}">${escapeHtml(label)}</p>${body}</div>\n`;
}

/** `/` menu entries, apart from BLOCKS so that pages without the editor don't download them. */
export const BLOCK_MENU: Partial<
	Record<BlockType["name"], { label: EditorMessageKey; markdown: string }>
> = {
	diagram: { label: "editor.diagram", markdown: "```mermaid\ngraph LR\n  A --> B\n```" },
};

export function drawBlocks(container: Element): Promise<unknown> {
	return Promise.all(BLOCKS.map((block) => block.draw?.(container)));
}

function asBlock<T extends Tokens.Generic>(plain: (token: T) => string) {
	return (token: T): string => {
		for (const block of BLOCKS) {
			const text = block.match(token);
			if (text !== null) return block.html(text, () => plain(token));
		}
		return plain(token);
	};
}
renderer.blockquote = asBlock<Tokens.Blockquote>(renderer.blockquote.bind(renderer));
renderer.code = asBlock<Tokens.Code>(renderer.code.bind(renderer));
renderer.paragraph = asBlock<Tokens.Paragraph>(renderer.paragraph.bind(renderer));

function bareUrlOf(token: Tokens.Paragraph): string | null {
	const only = token.tokens.length === 1 ? token.tokens[0] : null;
	if (only?.type !== "link") return null;
	const link = only as Tokens.Link;
	const raw = link.raw.trim();
	if (raw !== link.href && raw !== `<${link.href}>`) return null;
	return /^https?:\/\//i.test(link.href) ? link.href : null;
}

/**
 * Render untrusted markdown to sanitized HTML.
 *
 * Used for issue bodies, comments, and wiki content — all user-authored — so the
 * output is always passed through DOMPurify to strip scripts, event handlers, and
 * dangerous URLs before it reaches `dangerouslySetInnerHTML`.
 *
 * DOMPurify needs a DOM, so this returns "" during SSR (no `window`); the islands
 * that use it are client-rendered. Sanitization is covered by markdown.test.ts.
 */
export function renderMd(markdown: string): string {
	if (typeof window === "undefined") return "";
	return DOMPurify.sanitize(marked.parse(markdown, { renderer }) as string, {
		USE_PROFILES: { html: true },
	});
}

export const renderMarkdown = renderMd;

function mermaidTheme(): "dark" | "neutral" {
	const explicit = document.documentElement.getAttribute("data-theme");
	if (explicit) return explicit === "dark" ? "dark" : "neutral";
	return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "neutral";
}

function failureReason(err: unknown): string {
	const message = err instanceof Error ? err.message : String(err);
	return message.split("\n")[0].trim().slice(0, 200) || "unknown error";
}

function showMermaidFailure(node: HTMLElement, err: unknown): void {
	console.warn("Mermaid diagram failed to render", err);
	node.textContent = node.dataset.mermaidSrc ?? node.textContent;
	const note = document.createElement("div");
	note.className = "mermaid-error";
	note.setAttribute("role", "note");
	note.textContent = `Diagram failed to render: ${failureReason(err)}`;
	node.after(note);
}

let watchingMermaidTheme = false;

function watchMermaidTheme(): void {
	if (watchingMermaidTheme) return;
	watchingMermaidTheme = true;
	const redraw = () => void renderMermaidDiagrams(document.body);
	new MutationObserver(redraw).observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["data-theme"],
	});
	window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", redraw);
}

/**
 * Hydrate any `<pre class="mermaid">` placeholders inside `container` into
 * rendered SVG diagrams. Call after the sanitized HTML has been mounted. Never
 * rejects: a diagram that fails keeps its source and gets an inline note. Diagrams
 * already drawn in the current theme are skipped; a theme change re-draws them.
 */
export function renderMermaidDiagrams(container: Element): Promise<void> {
	mermaidQueue = mermaidQueue.then(() => drawMermaidDiagrams(container));
	return mermaidQueue;
}

let mermaidQueue: Promise<void> = Promise.resolve();

function isRendered(node: HTMLElement): boolean {
	for (let el: Element | null = node; el; el = el.parentElement) {
		if (getComputedStyle(el).display === "none") return false;
	}
	return true;
}

async function drawMermaidDiagrams(container: Element): Promise<void> {
	const theme = mermaidTheme();
	const nodes = [...container.querySelectorAll<HTMLElement>("pre.mermaid")].filter(
		(n) => n.dataset.mermaidTheme !== theme && isRendered(n)
	);
	if (nodes.length === 0) return;
	for (const node of nodes) {
		node.dataset.mermaidSrc ??= node.textContent ?? "";
		node.dataset.mermaidTheme = theme;
		if (node.nextElementSibling?.matches(".mermaid-error")) node.nextElementSibling.remove();
	}
	let mermaid: typeof import("mermaid")["default"];
	try {
		({ default: mermaid } = await import("mermaid"));
	} catch (err) {
		for (const node of nodes) showMermaidFailure(node, err);
		return;
	}
	mermaid.initialize({ startOnLoad: false, theme });
	watchMermaidTheme();
	for (const node of nodes) {
		node.removeAttribute("data-processed");
		node.textContent = node.dataset.mermaidSrc ?? "";
		try {
			await mermaid.run({ nodes: [node], suppressErrors: false });
		} catch (err) {
			for (const stray of document.querySelectorAll('[id^="dmermaid-"]')) stray.remove();
			showMermaidFailure(node, err);
		}
	}
}

// PROJ-488 (R6): a leading `---\n<yaml>\n---` block is metadata, not prose — the API
// parses it into the columns the metadata card renders from. Left in `content` (it's
// canonical markdown, edited as raw text and diffed in revisions), so the *rendered*
// view has to drop it; marked would otherwise turn the YAML into a setext <h2> that
// lands in the body and the table of contents. Mirrors the API's FRONTMATTER_RE.
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;

/**
 * Drops a leading `# Heading` that just repeats the page title. The wiki page header
 * already shows the title as its h1, so authors (and agents) who start the body with the
 * same `# Title` otherwise get it twice — and twice in the table of contents.
 */
export function stripLeadingTitle(md: string, title: string | undefined): string {
	if (!title) return md;
	const m = /^\s*#\s+(.+?)\s*#*\s*(?:\r?\n|$)/.exec(md);
	if (!m || m[1].trim().toLowerCase() !== title.trim().toLowerCase()) return md;
	return md.slice(m[0].length);
}

export function stripFrontmatter(markdown: string): string {
	return markdown.replace(FRONTMATTER_RE, "");
}

export interface WikiPageLink {
	text: string;
	slug: string;
}

// Stands in for the | of [[Title|label]], which would otherwise split a table cell.
const BAR = "\uFFFF";
const BARE_BAR = /(\[\[[^\]|\n]+)(?<!\\)\|(?=[^\]\n]+\]\])/g;
const WIKILINK = /^\[\[([^\]|\uFFFF]+?)(?:[|\uFFFF]([^\]]+?))?\]\]/;

// An extension, so that marked decides what is code and a [[ ]] there stays as written.
// Its own instance: only wiki pages have these links.
let slugFor: (title: string) => string | undefined;
const wikiMarked = new Marked({
	extensions: [
		{
			name: "wikilink",
			level: "inline",
			start: (src) => src.indexOf("[["),
			tokenizer(src) {
				const match = WIKILINK.exec(src);
				if (!match) return;
				const title = match[1].trim();
				// As in a Markdown link, an address in the label does not become a second one.
				const { inLink } = this.lexer.state;
				this.lexer.state.inLink = true;
				const tokens = this.lexer.inlineTokens(match[2]?.trim() ?? title);
				this.lexer.state.inLink = inLink;
				return { type: "wikilink", raw: match[0], title, tokens };
			},
			renderer({ title, tokens = [] }) {
				const label = this.parser.parseInline(tokens);
				const slug = slugFor(title);
				if (slug) return `<a href="/wiki/${encodeURIComponent(slug)}">${label}</a>`;
				const href = `?createTitle=${encodeURIComponent(title)}`;
				return `<span class="wiki-link-broken">${label} <a href="${href}">+</a></span>`;
			},
		},
	],
});

/**
 * Like renderMd, but resolves [[Page Title]] and [[Page Title|label]] wikilinks
 * against the page's own links and the provided page list before rendering.
 *
 * Found links become standard wiki navigation links. Broken links (no matching page)
 * render as a muted span with a "+" affordance to create the missing page.
 *
 * `links` is where the server says a saved page's links lead, which also covers titles the
 * target no longer has (PROJ-1284). Text not in it, such as an unsaved edit, is matched
 * against the current titles in `pages`.
 */
export function renderMdWithWikilinks(
	markdown: string,
	pages: ReadonlyArray<{ title: string; slug: string }>,
	links: readonly WikiPageLink[] = []
): string {
	if (typeof window === "undefined") return "";
	// PROJ-818: same fold as the API (services/wiki-links.ts#foldWikiTitle).
	const fold = (t: string) => t.normalize("NFC").toLowerCase();
	const titleMap = new Map([
		...pages.map((p) => [fold(p.title), p.slug] as const),
		...links.map((l) => [fold(l.text), l.slug] as const),
	]);
	slugFor = (title) => titleMap.get(fold(title));
	const html = wikiMarked.parse(markdown.replace(BARE_BAR, `$1${BAR}`), { renderer }) as string;
	return DOMPurify.sanitize(html.replaceAll(BAR, "|"), { USE_PROFILES: { html: true } });
}
