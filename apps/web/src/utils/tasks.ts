import { marked } from "marked";
import { stripFrontmatter, stripLeadingTitle } from "./markdown";

// The `[ ]` or `[x]` of a task item, as the API reads it (services/wiki.ts).
const TASK_RE =
	/^((?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])[ \t]))*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(?=\](?:\s|$))/;

/** Which of the page's boxes are ticked, in the order they are drawn. */
function taskStates(content: string, title: string | undefined): boolean[] {
	const states: boolean[] = [];
	const tokens = marked.lexer(stripLeadingTitle(stripFrontmatter(content), title));
	marked.walkTokens(tokens, (token) => {
		if (token.type === "list_item" && token.task) states.push(!!token.checked);
	});
	return states;
}

/** `content` with the task on this 1-based line ticked or not. */
export function setTask(content: string, line: number, checked: boolean): string {
	const lines = content.split("\n");
	lines[line - 1] = lines[line - 1].replace(TASK_RE, (all, before: string, state: string) =>
		(state !== " ") === checked ? all : `${before}${checked ? "x" : " "}`
	);
	return lines.join("\n");
}

/**
 * The 1-based line of the `index`th box: the one whose toggle changes that box and no
 * other. Text that only looks like a task, such as in a code block, changes none.
 */
export function findTaskLine(
	content: string,
	title: string | undefined,
	index: number
): number | null {
	const before = taskStates(content, title);
	if (index >= before.length) return null;
	const candidates = content
		.split("\n")
		.flatMap((text, i) => {
			const state = TASK_RE.exec(text)?.[2];
			return state ? [{ line: i + 1, checked: state === " " }] : [];
		})
		.map((candidate, nth) => ({ ...candidate, distance: Math.abs(nth - index) }))
		// Most likely first, as each try parses the page again.
		.sort((a, b) => a.distance - b.distance);
	const found = candidates.find(({ line, checked }) => {
		const after = taskStates(setTask(content, line, checked), title);
		return (
			after.length === before.length && after.every((s, i) => (s !== before[i]) === (i === index))
		);
	});
	return found?.line ?? null;
}
