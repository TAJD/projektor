import type { LanguageFn } from "highlight.js";
import hljs from "highlight.js/lib/core";
// Inline keeps the colours in this chunk: Astro would otherwise put them in every page.
import colours from "./highlight.css?inline";

type Loader = () => Promise<{ default: LanguageFn }>;

// One import() each, so that a page downloads only the languages it uses.
const LANGUAGES: Record<string, Loader> = {
	bash: () => import("highlight.js/lib/languages/bash"),
	c: () => import("highlight.js/lib/languages/c"),
	cpp: () => import("highlight.js/lib/languages/cpp"),
	csharp: () => import("highlight.js/lib/languages/csharp"),
	css: () => import("highlight.js/lib/languages/css"),
	diff: () => import("highlight.js/lib/languages/diff"),
	dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
	go: () => import("highlight.js/lib/languages/go"),
	ini: () => import("highlight.js/lib/languages/ini"),
	java: () => import("highlight.js/lib/languages/java"),
	javascript: () => import("highlight.js/lib/languages/javascript"),
	json: () => import("highlight.js/lib/languages/json"),
	markdown: () => import("highlight.js/lib/languages/markdown"),
	php: () => import("highlight.js/lib/languages/php"),
	powershell: () => import("highlight.js/lib/languages/powershell"),
	python: () => import("highlight.js/lib/languages/python"),
	ruby: () => import("highlight.js/lib/languages/ruby"),
	rust: () => import("highlight.js/lib/languages/rust"),
	shell: () => import("highlight.js/lib/languages/shell"),
	sql: () => import("highlight.js/lib/languages/sql"),
	typescript: () => import("highlight.js/lib/languages/typescript"),
	xml: () => import("highlight.js/lib/languages/xml"),
	yaml: () => import("highlight.js/lib/languages/yaml"),
};

const ALIASES = new Map(
	Object.entries({
		"c#": "csharp",
		"c++": "cpp",
		console: "shell",
		cs: "csharp",
		docker: "dockerfile",
		golang: "go",
		h: "c",
		html: "xml",
		js: "javascript",
		jsonc: "json",
		jsx: "javascript",
		md: "markdown",
		patch: "diff",
		ps1: "powershell",
		pwsh: "powershell",
		py: "python",
		rb: "ruby",
		rs: "rust",
		sh: "bash",
		svg: "xml",
		toml: "ini",
		ts: "typescript",
		tsx: "typescript",
		yml: "yaml",
		zsh: "bash",
	})
);

// Languages that colour another one inside them.
const EMBEDS: Record<string, string[]> = {
	dockerfile: ["bash"],
	markdown: ["xml"],
	shell: ["bash"],
	xml: ["css", "javascript"],
};

const style = document.createElement("style");
style.textContent = colours;

async function register(name: string): Promise<void> {
	if (!hljs.getLanguage(name)) hljs.registerLanguage(name, (await LANGUAGES[name]()).default);
}

export async function colourAll(blocks: [Element, string][]): Promise<void> {
	for (const [code, language] of blocks) {
		await colour(code, language);
		// Lets the page respond between one block and the next.
		await new Promise((next) => setTimeout(next));
	}
}

/** Colours `code` in place. A language we don't have stays plain, as does one that fails. */
async function colour(code: Element, language: string): Promise<void> {
	const name = ALIASES.get(language) ?? language;
	if (!Object.hasOwn(LANGUAGES, name)) return;
	try {
		await Promise.all([name, ...(EMBEDS[name] ?? [])].map(register));
		// A page change replaces <head>, so this is checked each time.
		if (!style.isConnected) document.head.append(style);
		// highlight.js escapes its input, so the result holds only its own spans.
		code.innerHTML = hljs.highlight(code.textContent ?? "", {
			language: name,
			ignoreIllegals: true,
		}).value;
	} catch (err) {
		console.warn(`Could not colour ${name} code`, err);
	}
}
