// The review for the slides: Markdown and simple HTML of the same content (the current board's
// "スライド用にコピー"). Copies what is on the screen; nothing is written anywhere.
import { markdownChecks, plainChecks } from "./goals";
import { GROUP_LABEL, type Group, type ReviewItem, type ReviewRow } from "./model";

export interface ReviewCopy {
	title: string;
	period: string;
	goal: string;
	done: number;
	planned: number;
	average: number | null;
	rows: ReviewRow[];
	nameOf: (login: string) => string;
	goals: Map<string, { heading: string; text: string }[]>;
	left: Map<string, ReviewItem[]>;
	notes: Record<string, string>;
}

const fmt = (n: number) => String(Math.round(n * 10) / 10);
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
const key = (p: ReviewItem) => String(p.ref ?? p.id);
const sp = (p: ReviewItem) => (typeof p.points === "number" ? `${fmt(p.points)} SP` : "SP なし");
const GROUPS: Group[] = ["done", "doing", "dropped"];
export const REFLECTION: [string, string][] = [
	["good", "良かったこと"],
	["change", "次に変えること"],
];

export function reviewMarkdown(c: ReviewCopy): string {
	const out = [`## ${c.title} レビュー${c.period ? `（${c.period}）` : ""}`, ""];
	if (c.goal) out.push(c.goal, "");
	out.push(
		`- 完了 SP: ${fmt(c.done)} / 計画 ${fmt(c.planned)}`,
		...(c.average !== null ? [`- ベロシティの平均（直近 3）: ${fmt(c.average)}`] : []),
		"",
		"### PBI",
		"",
		"| | PBI | 担当 | SP | 状態 |",
		"| --- | --- | --- | --- | --- |"
	);
	for (const g of GROUPS)
		for (const r of c.rows.filter((x) => x.group === g))
			out.push(
				`| ${cell(key(r.item))} | ${cell(r.item.title)} | ${cell(r.item.assignees.map(c.nameOf).join("、"))} | ${sp(r.item)} | ${g === "doing" ? cell(r.item.status) : GROUP_LABEL[g]} |`
			);
	const withGoals = c.rows.filter((r) => r.group !== "dropped" && c.goals.get(key(r.item))?.length);
	if (withGoals.length) {
		out.push("", "### デモゴール", "");
		for (const r of withGoals) {
			out.push(`#### ${r.item.title}（${sp(r.item)}）`, "");
			for (const g of c.goals.get(key(r.item)) ?? []) {
				if (g.heading) out.push(`##### ${g.heading}`, "");
				out.push(markdownChecks(g.text), "");
			}
		}
	}
	if (c.left.size) {
		out.push("### 残ったタスク", "");
		for (const r of c.rows) {
			const left = c.left.get(key(r.item));
			if (!left) continue;
			out.push(`#### ${r.item.title}`, "");
			for (const t of left) {
				const reason = c.notes[`reason:${t.ref ?? t.id}`]?.trim();
				out.push(`- ${cell(t.title)}${reason ? ` — ${cell(reason)}` : ""}`);
			}
			out.push("");
		}
	}
	out.push("### 反省", "");
	for (const [k, label] of REFLECTION)
		out.push(`#### ${label}`, "", c.notes[k]?.trim() || "（なし）", "");
	return `${out.join("\n").trimEnd()}\n`;
}

const esc = (s: string) =>
	s.replace(
		/[&<>"]/g,
		(ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] as string
	);
const para = (s: string) => `<p>${esc(s).replace(/\n/g, "<br>")}</p>`;

/** The same content as HTML, for pasting into slides (headings, a table, paragraphs). */
export function reviewHtml(c: ReviewCopy): string {
	const h: string[] = [
		`<h2>${esc(c.title)} レビュー${c.period ? `（${esc(c.period)}）` : ""}</h2>`,
	];
	if (c.goal) h.push(para(c.goal));
	h.push(
		`<p>完了 SP: ${fmt(c.done)} / 計画 ${fmt(c.planned)}${c.average !== null ? `<br>ベロシティの平均（直近 3）: ${fmt(c.average)}` : ""}</p>`,
		"<h3>PBI</h3>",
		"<table><tr><th>PBI</th><th>担当</th><th>SP</th><th>状態</th></tr>"
	);
	for (const g of GROUPS)
		for (const r of c.rows.filter((x) => x.group === g))
			h.push(
				`<tr><td>${esc(r.item.title)}</td><td>${esc(r.item.assignees.map(c.nameOf).join("、"))}</td><td>${sp(r.item)}</td><td>${esc(g === "doing" ? r.item.status : GROUP_LABEL[g])}</td></tr>`
			);
	h.push("</table>");
	const withGoals = c.rows.filter((r) => r.group !== "dropped" && c.goals.get(key(r.item))?.length);
	if (withGoals.length) {
		h.push("<h3>デモゴール</h3>");
		for (const r of withGoals) {
			h.push(`<h4>${esc(r.item.title)}（${sp(r.item)}）</h4>`);
			for (const g of c.goals.get(key(r.item)) ?? []) {
				if (g.heading) h.push(`<h5>${esc(g.heading)}</h5>`);
				h.push(para(plainChecks(g.text)));
			}
		}
	}
	if (c.left.size) {
		h.push("<h3>残ったタスク</h3><ul>");
		for (const [, left] of c.left)
			for (const t of left) {
				const reason = c.notes[`reason:${t.ref ?? t.id}`]?.trim();
				h.push(`<li>${esc(t.title)}${reason ? ` — ${esc(reason)}` : ""}</li>`);
			}
		h.push("</ul>");
	}
	h.push("<h3>反省</h3>");
	for (const [k, label] of REFLECTION)
		h.push(`<h4>${label}</h4>`, para(c.notes[k]?.trim() || "（なし）"));
	return h.join("\n");
}

/** Copy both forms in one press (HTML where the browser allows it, Markdown always). */
export async function copyReview(c: ReviewCopy, nav: Navigator = navigator): Promise<boolean> {
	const md = reviewMarkdown(c);
	try {
		if (typeof ClipboardItem !== "undefined" && nav.clipboard?.write) {
			await nav.clipboard.write([
				new ClipboardItem({
					"text/plain": new Blob([md], { type: "text/plain" }),
					"text/html": new Blob([reviewHtml(c)], { type: "text/html" }),
				}),
			]);
			return true;
		}
		await nav.clipboard.writeText(md);
		return true;
	} catch {
		return false;
	}
}
