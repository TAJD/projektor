// Inline, like the highlighter's colours: Astro would otherwise put these in every page.
import styles from "./code-blocks.css?inline";

const COPIED_MS = 2000;
// About 800 lines. highlight.js cannot pause, and 5,000 lines held a slowed CPU for over a second.
const MAX_COLOURED_CHARS = 30_000;

const style = document.createElement("style");
style.textContent = styles;

function addCopyButton(code: Element): void {
	const pre = code.parentElement as Element;
	const t = (key: "common.copy" | "common.copied", fallback: string) =>
		window.__projektorI18n?.t(key) ?? fallback;
	const button = document.createElement("button");
	button.type = "button";
	button.className = "code-copy";
	button.dataset.i18n = "common.copy";
	button.textContent = t("common.copy", "Copy");
	const status = document.createElement("span");
	status.className = "sr-only";
	status.setAttribute("role", "status");

	let reset: ReturnType<typeof setTimeout> | undefined;
	button.addEventListener("click", async () => {
		try {
			// Markdown ends every block with a newline that is not part of the source.
			await navigator.clipboard.writeText((code.textContent ?? "").replace(/\n$/, ""));
		} catch {
			return;
		}
		button.textContent = status.textContent = t("common.copied", "Copied");
		clearTimeout(reset);
		reset = setTimeout(() => {
			status.textContent = "";
			button.textContent = t("common.copy", "Copy");
		}, COPIED_MS);
	});

	const bar = document.createElement("div");
	bar.className = "code-bar";
	bar.append(status, button);
	const block = document.createElement("div");
	block.className = "code-block";
	pre.replaceWith(block);
	block.append(bar, pre);
}

/** Gives every code block a copy button, and colours those that name a language. */
export async function drawCodeBlocks(container: Element): Promise<void> {
	// A page change replaces <head>, so this is checked each time.
	if (!style.isConnected) document.head.append(style);
	const named: [Element, string][] = [];
	for (const code of container.querySelectorAll("pre > code")) {
		if (code.closest(".code-block")) continue;
		addCopyButton(code);
		const language = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1];
		if (language && (code.textContent?.length ?? 0) <= MAX_COLOURED_CHARS)
			named.push([code, language.toLowerCase()]);
	}
	if (named.length === 0) return;
	try {
		const { colourAll } = await import("./highlight");
		await colourAll(named);
	} catch (err) {
		console.warn("No code colouring", err);
	}
}
