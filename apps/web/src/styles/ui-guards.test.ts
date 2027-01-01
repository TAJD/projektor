import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The rules of the Design System wiki page, as static scans (PROJ-1182). Each rule has an
// explicit EXCEPTIONS list, keyed by file and a snippet of the offending tag or line.

const SRC = join(__dirname, "..");

type Exception = { file: string; match: string; reason: string };

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
	);
}

const files = walk(SRC).map((path) => ({
	path: relative(SRC, path).replaceAll("\\", "/"),
	text: readFileSync(path, "utf-8"),
}));

const markup = files.filter((f) => /\.(tsx|astro)$/.test(f.path) && !f.path.includes(".test."));
const outsideUi = markup.filter((f) => !f.path.startsWith("islands/ui/"));

/** The opening tags `<name …>` in `text`, skipping `>` inside braces and quotes. */
function openingTags(text: string, name: string): string[] {
	const tags: string[] = [];
	const start = new RegExp(`<${name}(?=[\\s/>])`, "g");
	for (const m of text.matchAll(start)) {
		let depth = 0;
		let quote = "";
		let i = m.index + m[0].length;
		for (; i < text.length; i++) {
			const c = text[i];
			if (quote) {
				if (c === quote) quote = "";
			} else if (c === '"' || c === "`" || (c === "'" && depth > 0)) quote = c;
			else if (c === "{") depth++;
			else if (c === "}") depth--;
			else if (c === ">" && depth === 0) break;
		}
		tags.push(text.slice(m.index, i + 1));
	}
	return tags;
}

/** `tag` plus the string value of every class constant it names. */
function withConstants(tag: string, text: string): string {
	const values = [...tag.matchAll(/\b[A-Z][A-Z0-9_]{2,}\b/g)].map((m) => {
		const decl = new RegExp(`const ${m[0]}\\b[^=]*=\\s*(["'\`])([\\s\\S]*?)\\1`).exec(text);
		return decl?.[2] ?? "";
	});
	return [tag, ...values].join(" ");
}

function scanTags(
	sources: typeof files,
	names: string[],
	offends: (tag: string) => boolean
): [string, string][] {
	return sources.flatMap((f) =>
		names.flatMap((name) =>
			openingTags(f.text, name)
				.filter((tag) => offends(withConstants(tag, f.text)))
				.map((tag): [string, string] => [f.path, tag.replace(/\s+/g, " ")])
		)
	);
}

function scanLines(sources: typeof files, pattern: RegExp): [string, string][] {
	return sources.flatMap((f) =>
		f.text
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => !/^(\/\/|\/\*|\*)/.test(line) && pattern.test(line))
			.map((line): [string, string] => [f.path, line])
	);
}

function expectClean(found: [string, string][], exceptions: Exception[] = []) {
	const allows = (e: Exception, [file, snippet]: [string, string]) =>
		e.file === file && snippet.includes(e.match);
	expect(found.filter((hit) => !exceptions.some((e) => allows(e, hit)))).toEqual([]);
	// A stale exception hides the next offender that happens to match it.
	expect(exceptions.filter((e) => !found.some((hit) => allows(e, hit)))).toEqual([]);
}

const cls = (pattern: string) => new RegExp(`(?<![\\w-])(?:${pattern})(?![\\w-])`);

describe("UI guards", () => {
	it("has no hand-rolled bordered <button>/<a>", () => {
		const bordered = cls("border(-[\\w-]+)?");
		const padded = cls("p[xy]?-[\\w.[\\]]+");
		expectClean(
			scanTags(
				markup,
				["button", "a"],
				(tag) =>
					bordered.test(tag.replace(/border-(none|0)(?![\w-])/g, "")) &&
					padded.test(tag) &&
					!cls("btn").test(tag)
			),
			[
				{
					file: "islands/FeedbackInbox.tsx",
					match: "onClick={onClick}",
					reason: "a dashed card-sized tile, not a button row control",
				},
				{
					file: "islands/FeedbackInbox.tsx",
					match: "href={`/feedback/",
					reason: "a whole card as a link",
				},
				{
					file: "islands/issue-list/FiltersPopover.tsx",
					match: "key={s.id}",
					reason: "toggle chip",
				},
				{
					file: "islands/issue-list/FiltersPopover.tsx",
					match: "key={p}",
					reason: "toggle chip",
				},
				{
					file: "islands/IssueDetailParts.tsx",
					match: "onClick={copyLink}",
					reason: "the issue-ref copy chip is meant to look like a chip",
				},
				{
					file: "islands/IssueDetailParts.tsx",
					match: "onLink(r.id)",
					reason: "a search result list row",
				},
				{
					file: "islands/IssueDetailParts.tsx",
					match: "setComposing(true)",
					reason: "a field-shaped prompt that opens the comment editor",
				},
				{
					file: "islands/IssueDetailParts.tsx",
					match: "parentEpic.project_key",
					reason: "parent epic chip",
				},
				{
					file: "islands/ProjectLanding.tsx",
					match: "onPick(null)",
					reason: "the None entry of a colour swatch row",
				},
				{
					file: "islands/wiki/TableOfContents.tsx",
					match: "TOC_LINK_BASE_CLASS",
					reason: "table-of-contents link with a left marker border",
				},
			]
		);
	});

	it("passes no height classes to <Button>", () => {
		const height = cls("(max-sm:|sm:)?(min-h|h|py)-[\\w.[\\]()-]+");
		expectClean(
			scanTags(outsideUi, ["Button"], (tag) => height.test(tag)),
			[]
		);
	});

	it("never puts the low-contrast divider border on a field", () => {
		expectClean(
			scanTags(markup, ["input", "textarea", "select", "Input", "Textarea"], (tag) =>
				cls("border-border").test(tag)
			),
			[]
		);
	});

	it("has no raw text field outside ui/", () => {
		const nonText = /type="(checkbox|radio|file|hidden|range|color)"/;
		expectClean(
			scanTags(outsideUi, ["input", "textarea"], (tag) => !nonText.test(tag)),
			[
				{
					file: "islands/LazyMarkdownEditor.tsx",
					match: "border-0",
					reason: "the borderless markdown editor body",
				},
			]
		);
	});

	it("uses only the type scale, no arbitrary text sizes", () => {
		expectClean(scanLines(markup, /(?<![\w-])text-\[(length:)?[\d.]+(rem|px|em|%)?\]/), []);
	});

	it("uses no raw palette colour classes", () => {
		const palette =
			"slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
		expectClean(
			scanLines(
				markup,
				new RegExp(`(?<![\\w-])(text|bg|border|ring|fill|stroke)-(${palette})-\\d`)
			),
			[]
		);
	});

	it("uses no window.alert / window.confirm", () => {
		const sources = files.filter(
			(f) => /\.(tsx?|astro)$/.test(f.path) && !f.path.includes(".test.")
		);
		expectClean(
			scanLines(sources, /(?<![\w.])(?<!function )((window|globalThis)\.)?(alert|confirm)\(/),
			[]
		);
	});

	it("removes no focus outline without a focus-visible replacement", () => {
		expectClean(
			scanLines(markup, /^(?!.*focus-(visible|ring)).*(?<![\w-])outline-(none|hidden)(?![\w-])/),
			[
				{
					file: "islands/ProjectTagSettings.tsx",
					match: "outline-none",
					reason: "a heading that is only a programmatic focus target",
				},
			]
		);
	});

	it("casts shadows only through the elevation tokens", () => {
		expectClean(
			scanLines(
				markup,
				/(?<![\w-])shadow(-(2xs|xs|sm|md|lg|xl|2xl|inner))?(?=["\s`}])(?<=class.*)/
			),
			[]
		);
		// .ts and .tsx too: some islands carry their CSS in a template string.
		const styled = files.filter(
			(f) =>
				/\.(css|tsx?|astro)$/.test(f.path) &&
				!f.path.includes(".test.") &&
				f.path !== "styles/tokens.css"
		);
		expectClean(scanLines(styled, /box-shadow:(?!\s*(var\(--elevation-|none))/), []);
	});

	it("sizes no text inline", () => {
		expectClean(scanLines(markup, /style="[^"]*font-size:\s*[\d.]/), []);
	});

	it("renders page titles through PageHeader", () => {
		expectClean(scanLines(outsideUi, /<h1\b/), [
			{ file: "islands/IssueDetailParts.tsx", match: "<h1", reason: "click-to-edit title" },
			{
				file: "islands/wiki/ArticleHeader.tsx",
				match: "page-title",
				reason: "title swapped for an input",
			},
			{ file: "islands/ShareView.tsx", match: "{issue.title}", reason: "public page layout" },
			{ file: "islands/ShareView.tsx", match: "{page.title}", reason: "public page layout" },
		]);
	});

	it("builds tables, dialogs, badges and labels from the shared components", () => {
		expectClean(scanLines(outsideUi, /^<table\b/), []);
		expectClean(scanLines(outsideUi, /role="dialog"/), [
			{ file: "islands/GlossaryHelp.tsx", match: "dialog", reason: "a non-modal help popover" },
			{ file: "islands/MetricHelp.tsx", match: "dialog", reason: "a non-modal help popover" },
		]);
		expectClean(
			scanTags(outsideUi, ["span", "div"], (tag) => /class="([^"]* )?badge[ "]/.test(tag)),
			[]
		);
		// A raw label is either screen-reader only or wraps a checkbox or file input.
		expectClean(
			scanTags(
				// Comments here talk about <label>.
				outsideUi.map((f) => ({
					...f,
					text: f.text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""),
				})),
				["label"],
				(tag) => !cls("sr-only|cursor-pointer").test(tag)
			),
			[]
		);
	});
});
