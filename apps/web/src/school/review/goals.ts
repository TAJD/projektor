// A PBI's demo goal from its body (the same reading as the current board's goalSections/demoGoals):
// the sections under the goal headings, outside code fences and comments. When both an experience
// heading and an acceptance heading are there, both are shown with their headings.

const GOAL_HEADINGS = [
	"ユーザーに提供する体験",
	"受け入れ条件・デモ確認内容",
	"受け入れ条件",
	"デモゴール",
	"提供したい体験",
	"Demo goal",
	"デモのゴール",
];
const EXPERIENCE = [
	"ユーザーに提供する体験",
	"デモゴール",
	"提供したい体験",
	"Demo goal",
	"デモのゴール",
];
const CRITERIA = ["受け入れ条件・デモ確認内容", "受け入れ条件"];

export function goalSections(body: string | null | undefined): { name: string; text: string }[] {
	const clean = String(body ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
	let fence: string | null = null;
	const sections: { name: string; level: number; lines: string[] }[] = [];
	let current: (typeof sections)[number] | null = null;
	for (const line of clean.split("\n")) {
		const f = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
		if (f) {
			if (!fence) fence = f[1];
			else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
			continue;
		}
		if (fence) continue;
		const h = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*$/);
		if (h) {
			if (current && h[1].length <= current.level) current = null;
			const name = h[2].trim();
			if (GOAL_HEADINGS.includes(name)) {
				current = { name, level: h[1].length, lines: [] };
				sections.push(current);
				continue;
			}
		}
		if (current) current.lines.push(line);
	}
	return GOAL_HEADINGS.flatMap((name) => {
		const matches = sections.filter((s) => s.name === name);
		return matches.length
			? [
					{
						name,
						text: matches
							.map((s) => s.lines.join("\n").trim())
							.filter(Boolean)
							.join("\n\n"),
					},
				]
			: [];
	});
}

/** [experience, criteria] with headings when both are written; else the first section alone, no heading. */
export function demoGoals(body: string | null | undefined): { heading: string; text: string }[] {
	const sections = goalSections(body);
	const first = (names: string[]) =>
		names.map((n) => sections.find((s) => s.name === n)).find((s) => s?.text);
	const experience = first(EXPERIENCE);
	const criteria = first(CRITERIA);
	if (experience && criteria)
		return [
			{ heading: experience.name, text: experience.text },
			{ heading: criteria.name, text: criteria.text },
		];
	const single = sections[0]?.text ?? "";
	return single ? [{ heading: "", text: single }] : [];
}

const CHECK_LINE = /^(\s*)([-*+])\s+\[([ xX])\](?=\s)\s*/;
const mark = (x: string) => (x.trim() ? "✓" : "□");
/** "- [x] 文" → "✓ 文" for the screen and slides. */
export const plainChecks = (text: string) =>
	text
		.split("\n")
		.map((l) => l.replace(CHECK_LINE, (_, sp: string, _b: string, x: string) => `${sp}${mark(x)} `))
		.join("\n");
/** "- [x] 文" → "- ✓ 文" for Markdown (still a list). */
export const markdownChecks = (text: string) =>
	text
		.split("\n")
		.map((l) =>
			l.replace(CHECK_LINE, (_, sp: string, b: string, x: string) => `${sp}${b} ${mark(x)} `)
		)
		.join("\n");
