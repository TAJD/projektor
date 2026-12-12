// The PR trail, filled in without anyone typing: a Cron Trigger reads the PRs of the school's
// repositories (school_pr_repos, D1 — add or remove a row to change them) from GitHub's REST API
// without a key, and links each PR to a PBI or Task the way the board guesses (ideaboost-whiteboard
// web/work-guess.js, ADR 029), strongest first:
//   1. what the bot wrote with the `pr` op (/bot/scrum) — the guesses below never override it
//   2. a number in the PR's body or branch name that is a PBI or Task (ref `github:<n>`, an
//      engineer-first/idea-boost issue)
//   3. the body points at another idea-boost PR whose link was found by 2 (one step only)
//   4. the author has exactly one PBI in progress in the current sprint (open PRs, or ones
//      opened / closed during the sprint)
// The board's 5th rule (the AI's guess, on request) is not carried over. Commit messages are not
// read (one more request per PR). Guesses are not kept: every run decides them again from the
// PRs as they are now, so a better rule or a bot's link simply replaces them.
// Unauthenticated, GitHub allows 60 requests an hour per address, and a 304 still counts, so
// each repository is read once an hour (one page of the 100 most recently updated PRs; three
// pages the first time). A private repository answers 404 and is marked `unreadable`.

import type { ServiceCtx } from "../../services/types";
import { jstDate } from "../daily/calendar";
import { ensureSchoolTables, fieldIds, load, project, snapshotOf } from "./service";

export const DEFAULT_REPOS = [
	"engineer-first/idea-boost",
	"junhat6/laminar",
	"junhat6/ideaboost-whiteboard",
	"junhat6/kobe-student-hub",
	"engineer-first/kobe-student-hack-2027",
];
/** Whose issue numbers the PBIs carry (ref `github:<n>`). */
export const ISSUE_REPO = "engineer-first/idea-boost";
export const DOING = ["壁打ち中", "着手可能", "作業中"];
const MIN_GAP_SEC = 50 * 60;

export interface PrRef {
	number: number;
	from: "body" | "branch";
}
export interface SyncedPr {
	repo: string;
	number: number;
	state: "open" | "merged" | "closed";
	author: string | null;
	openedAt: string | null;
	closedAt: string | null;
	refs: PrRef[];
}
export interface GuessItem {
	issueId: string;
	/** The idea-boost issue number, when the ref is `github:<n>`. */
	github: number | null;
	kind: "pbi" | "task";
	/** A Task's PBI. */
	parent: string | null;
	status: string;
	assignees: string[];
	sprint: number | null;
}
export type GuessReason = "body" | "branch" | "chain" | "assignee";

/**
 * idea-boost issue numbers a PR mentions: `#n` in the body and numbers in the branch name of an
 * idea-boost PR, and links to idea-boost issues / PRs from any repository. Six digits and more
 * are colours (#334155), not numbers; at most 12, never the PR itself.
 */
export function workRefs(
	repo: string,
	pr: { number: number; body: string | null; branch: string | null }
) {
	const own = repo.toLowerCase() === ISSUE_REPO;
	const refs: PrRef[] = [];
	const seen = new Set<string>();
	const add = (from: PrRef["from"], n: number) => {
		const key = `${from}:${n}`;
		if ((own && n === pr.number) || n < 1 || seen.has(key) || refs.length >= 12) return;
		seen.add(key);
		refs.push({ number: n, from });
	};
	const body = (pr.body ?? "").slice(0, 20_000);
	for (const m of body.matchAll(
		/github\.com\/engineer-first\/idea-boost\/(?:issues|pull)\/([1-9]\d{0,4})(?!\d)/gi
	))
		add("body", Number(m[1]));
	if (own) {
		for (const m of body.matchAll(/(?<![\w/&])#([1-9]\d{0,4})(?!\d)/g)) add("body", Number(m[1]));
		for (const m of (pr.branch ?? "").matchAll(/(?:^|[/_-])([1-9]\d{0,4})(?=$|[/_-])/g))
			add("branch", Number(m[1]));
	}
	return refs;
}

const keyOf = (repo: string, number: number) => `${repo}#${number}`;

/** PR → the item it is for and why. PRs the bot linked (or said have none) are left out. */
export function guessWork(
	prs: SyncedPr[],
	items: GuessItem[],
	sprint: { number: number; start: string; review: string } | null
) {
	const byGithub = new Map(
		items.filter((i) => i.github !== null).map((i) => [i.github as number, i])
	);
	const out = new Map<string, { issueId: string; reason: GuessReason }>();
	// 2
	for (const pr of prs)
		for (const from of ["body", "branch"] as const) {
			const hit = pr.refs
				.filter((r) => r.from === from)
				.map((r) => byGithub.get(r.number))
				.find(Boolean);
			if (hit) {
				out.set(keyOf(pr.repo, pr.number), { issueId: hit.issueId, reason: from });
				break;
			}
		}
	// 3 (one step: a PR stacked on another idea-boost PR)
	for (const pr of prs) {
		if (out.has(keyOf(pr.repo, pr.number))) continue;
		const via = pr.refs
			.filter((r) => r.from === "body")
			.map((r) => out.get(keyOf(ISSUE_REPO, r.number)))
			.find((g) => g && g.reason !== "chain");
		if (via) out.set(keyOf(pr.repo, pr.number), { issueId: via.issueId, reason: "chain" });
	}
	// 4
	if (sprint) {
		const during = (d: string | null) => !!d && d >= sprint.start && d <= sprint.review;
		const pbiOf = (i: GuessItem) => (i.kind === "task" ? i.parent : i.issueId);
		const pbis = new Set(
			items.filter((i) => i.kind === "pbi" && i.sprint === sprint.number).map((i) => i.issueId)
		);
		for (const pr of prs) {
			if (out.has(keyOf(pr.repo, pr.number)) || !pr.author) continue;
			if (!(pr.state === "open" || during(pr.openedAt) || during(pr.closedAt))) continue;
			const mine = new Set(
				items
					.filter((i) => DOING.includes(i.status) && i.assignees.includes(pr.author as string))
					.map(pbiOf)
					.filter((id): id is string => !!id && pbis.has(id))
			);
			if (mine.size === 1)
				out.set(keyOf(pr.repo, pr.number), { issueId: [...mine][0], reason: "assignee" });
		}
	}
	return out;
}

export interface GithubPr {
	number: number;
	state: "open" | "closed";
	title: string;
	body: string | null;
	draft?: boolean;
	user: { login: string; type: string } | null;
	head: { ref: string } | null;
	created_at: string;
	closed_at: string | null;
	merged_at: string | null;
}
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const jst = (iso: string | null) => (iso ? jstDate(Date.parse(iso)) : null);

/** Reads one repository. `etag` null means the first read (up to three pages). */
async function readRepo(
	fetcher: Fetch,
	repo: string,
	etag: string | null
): Promise<{ status: string; etag: string | null; prs: GithubPr[] | null }> {
	const pages = etag ? 1 : 3;
	const all: GithubPr[] = [];
	let first: string | null = null;
	for (let page = 1; page <= pages; page++) {
		const res = await fetcher(
			`https://api.github.com/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${page}`,
			{
				headers: {
					accept: "application/vnd.github+json",
					"user-agent": "laminar-school-trail",
					"x-github-api-version": "2022-11-28",
					...(page === 1 && etag ? { "if-none-match": etag } : {}),
				},
			}
		);
		if (page === 1 && res.status === 304) return { status: "ok", etag, prs: null };
		if (res.status === 404 || res.status === 401)
			return { status: "unreadable", etag: null, prs: null };
		if (!res.ok) {
			// Why GitHub refused (403 / 429 with the rate limit left), kept in school_pr_repos.status.
			// Pages already read are kept.
			const why = `limited ${res.status} left=${res.headers.get("x-ratelimit-remaining") ?? "?"}`;
			if (page === 1) return { status: why, etag, prs: null };
			break;
		}
		if (page === 1) first = res.headers.get("etag");
		const list = (await res.json()) as GithubPr[];
		all.push(...list);
		if (list.length < 100) break;
	}
	return { status: "ok", etag: first, prs: all };
}

export interface SyncResult {
	workspaceId: string;
	repos: { repo: string; status: string; read: number }[];
	prs: number;
	linked: number;
	unlinked: number;
}

/** One run for every workspace that has the school record. */
export async function syncSchoolPrs(
	db: D1Database,
	opts: { fetch?: Fetch; nowMs?: number; force?: boolean } = {}
): Promise<SyncResult[]> {
	await ensureSchoolTables(db);
	const fetcher = opts.fetch ?? ((u, i) => fetch(u, i));
	const nowMs = opts.nowMs ?? Date.now();
	const nowSec = Math.floor(nowMs / 1000);
	const spaces = (
		await db
			.prepare(
				"SELECT DISTINCT p.workspace_id AS id FROM projects p JOIN school_items s ON s.workspace_id = p.workspace_id WHERE p.key = 'SCRUM'"
			)
			.all<{ id: string }>()
	).results;
	const out: SyncResult[] = [];
	for (const { id: ws } of spaces) {
		const count = await db
			.prepare("SELECT COUNT(*) AS n FROM school_pr_repos WHERE workspace_id = ?")
			.bind(ws)
			.first<{ n: number }>();
		if (!count?.n)
			await db.batch(
				DEFAULT_REPOS.map((r) =>
					db
						.prepare(
							"INSERT OR IGNORE INTO school_pr_repos (workspace_id, repo, status) VALUES (?, ?, 'new')"
						)
						.bind(ws, r)
				)
			);
		const repos = (
			await db
				.prepare(
					"SELECT repo, etag, checked_at FROM school_pr_repos WHERE workspace_id = ? ORDER BY repo"
				)
				.bind(ws)
				.all<{ repo: string; etag: string | null; checked_at: number | null }>()
		).results;
		const result: SyncResult = { workspaceId: ws, repos: [], prs: 0, linked: 0, unlinked: 0 };
		for (const r of repos) {
			if (!opts.force && r.checked_at && nowSec - r.checked_at < MIN_GAP_SEC) {
				result.repos.push({ repo: r.repo, status: "skipped", read: 0 });
				continue;
			}
			let got: Awaited<ReturnType<typeof readRepo>>;
			try {
				got = await readRepo(fetcher, r.repo, r.etag);
			} catch {
				got = { status: "limited", etag: r.etag, prs: null };
			}
			// A repository GitHub refused (or that is private) is skipped quietly: the mini's push
			// (POST /bot/scrum/prs) fills it, and its status says so ("pushed ...") until then.
			await db
				.prepare(
					`UPDATE school_pr_repos SET etag = ?, checked_at = ?,
					   status = CASE WHEN ? <> 'ok' AND status LIKE 'pushed%' THEN status ELSE ? END
					 WHERE workspace_id = ? AND repo = ?`
				)
				.bind(got.etag, nowSec, got.status, got.status, ws, r.repo)
				.run();
			const humans = await storePrs(db, ws, r.repo, got.prs ?? [], nowSec);
			result.repos.push({ repo: r.repo, status: got.status, read: humans });
		}
		Object.assign(result, await relink(db, ws, nowMs));
		out.push(result);
	}
	return out;
}

/**
 * Keeps PRs as GitHub's REST API lists them (the cron's read, or the mini's push): state, title,
 * author, branch, dates and the issue numbers in the body / branch. The body itself is not kept.
 * The same repo + number is one PR, overwritten by whichever read comes last. Bots' PRs are
 * left out. Returns how many were kept.
 */
export async function storePrs(
	db: D1Database,
	ws: string,
	repo: string,
	list: GithubPr[],
	nowSec: number
) {
	const humans = list.filter((p) => p.user && p.user.type !== "Bot");
	const stmts: D1PreparedStatement[] = [];
	for (const p of humans) {
		const state = p.merged_at ? "merged" : p.state === "open" ? "open" : "closed";
		const refs = workRefs(repo, { number: p.number, body: p.body, branch: p.head?.ref ?? null });
		stmts.push(
			db
				.prepare(
					`INSERT INTO school_prs (workspace_id, repo, number, state, title, updated_at) VALUES (?, ?, ?, ?, ?, ?)
					 ON CONFLICT(workspace_id, repo, number) DO UPDATE SET state = excluded.state, title = excluded.title, updated_at = excluded.updated_at`
				)
				.bind(ws, repo, p.number, state, p.title.slice(0, 300), nowSec),
			db
				.prepare(
					`INSERT INTO school_pr_meta (workspace_id, repo, number, author, branch, opened_at, closed_at, refs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
					 ON CONFLICT(workspace_id, repo, number) DO UPDATE SET author = excluded.author, branch = excluded.branch,
					   opened_at = excluded.opened_at, closed_at = excluded.closed_at, refs = excluded.refs`
				)
				.bind(
					ws,
					repo,
					p.number,
					(p.user?.login ?? "").toLowerCase() || null,
					(p.head?.ref ?? "").slice(0, 200) || null,
					jst(p.created_at),
					jst(p.merged_at ?? p.closed_at),
					JSON.stringify(refs)
				)
		);
	}
	for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
	return humans.length;
}

/**
 * The mini's push (POST /bot/scrum/prs): PRs it read with gh and the GitHub App's short-lived
 * token, for repositories the cron cannot read without a key. Stored like the cron's read and
 * linked by the same guesses (the bot's pr op still wins). Per repository: how many came, how
 * many are linked to a PBI or Task, how many to nothing.
 */
export async function pushPrs(
	ctx: { db: D1Database; workspaceId: string },
	input: { repos: { repo: string; prs: GithubPr[] }[] },
	nowMs: number = Date.now()
) {
	const { db, workspaceId: ws } = ctx;
	await ensureSchoolTables(db);
	const nowSec = Math.floor(nowMs / 1000);
	const kept: Record<string, number> = {};
	for (const r of input.repos) {
		kept[r.repo] = await storePrs(db, ws, r.repo, r.prs, nowSec);
		await db
			.prepare(
				`INSERT INTO school_pr_repos (workspace_id, repo, checked_at, status) VALUES (?, ?, ?, ?)
				 ON CONFLICT(workspace_id, repo) DO UPDATE SET status = excluded.status`
			)
			.bind(ws, r.repo, nowSec, `pushed ${jstDate(nowMs)}`)
			.run();
	}
	const total = await relink(db, ws, nowMs);
	const rows = (
		await db
			.prepare(
				`SELECT p.repo, COUNT(*) AS n,
				   SUM(CASE WHEN EXISTS (SELECT 1 FROM school_pr_links l WHERE l.workspace_id = p.workspace_id AND l.repo = p.repo AND l.number = p.number)
				         OR (COALESCE(m.by_bot, 0) = 0 AND EXISTS (SELECT 1 FROM school_pr_guesses g WHERE g.workspace_id = p.workspace_id AND g.repo = p.repo AND g.number = p.number))
				       THEN 1 ELSE 0 END) AS linked
				 FROM school_prs p LEFT JOIN school_pr_meta m ON m.workspace_id = p.workspace_id AND m.repo = p.repo AND m.number = p.number
				 WHERE p.workspace_id = ? GROUP BY p.repo ORDER BY p.repo`
			)
			.bind(ws)
			.all<{ repo: string; n: number; linked: number | null }>()
	).results;
	return {
		received: kept,
		repos: rows.map((r) => ({
			repo: r.repo,
			prs: r.n,
			linked: r.linked ?? 0,
			unlinked: r.n - (r.linked ?? 0),
		})),
		...total,
	};
}

/** Decides every guess again for one workspace (the bot's own links are left alone). */
export async function relink(db: D1Database, ws: string, nowMs: number) {
	const ctx = { db, workspaceId: ws } as ServiceCtx;
	const projectId = await project(ctx, false);
	const data = await load(ctx, projectId, await fieldIds(ctx, projectId, false));
	const snap = snapshotOf(data, {});
	const idOf = new Map(data.rows.map((r) => [r.number, r.id]));
	const refToId = new Map(data.rows.map((r) => [r.ref ?? r.number, r.id]));
	const github = (ref: string | null) => {
		const m = /^github:(\d+)$/.exec(ref ?? "");
		return m ? Number(m[1]) : null;
	};
	const items: GuessItem[] = [
		...snap.pbis.map((p) => ({
			issueId: idOf.get(p.id) as string,
			github: github(p.ref),
			kind: "pbi" as const,
			parent: null,
			status: p.status,
			assignees: p.assignees.map((l) => l.toLowerCase()),
			sprint: p.sprint,
		})),
		...snap.tasks.map((t) => ({
			issueId: idOf.get(t.id) as string,
			github: github(t.ref),
			kind: "task" as const,
			parent: t.pbi == null ? null : (refToId.get(t.pbi) ?? null),
			status: t.status,
			assignees: t.assignees.map((l) => l.toLowerCase()),
			sprint: t.sprint,
		})),
	];
	const today = jstDate(nowMs);
	const cur = data.sprints.find(
		(s) => s.start && s.review && s.start <= today && today <= s.review
	);
	const rows = (
		await db
			.prepare(
				`SELECT p.repo, p.number, p.state, m.author, m.opened_at, m.closed_at, m.refs FROM school_prs p
				 JOIN school_pr_meta m ON m.workspace_id = p.workspace_id AND m.repo = p.repo AND m.number = p.number
				 WHERE p.workspace_id = ? AND m.by_bot = 0`
			)
			.bind(ws)
			.all<{
				repo: string;
				number: number;
				state: SyncedPr["state"];
				author: string | null;
				opened_at: string | null;
				closed_at: string | null;
				refs: string | null;
			}>()
	).results;
	const prs: SyncedPr[] = rows.map((r) => ({
		repo: r.repo,
		number: r.number,
		state: r.state,
		author: r.author,
		openedAt: r.opened_at,
		closedAt: r.closed_at,
		refs: r.refs ? (JSON.parse(r.refs) as PrRef[]) : [],
	}));
	const guesses = guessWork(
		prs,
		items.filter((i) => i.issueId),
		cur?.start && cur.review ? { number: cur.number, start: cur.start, review: cur.review } : null
	);
	const stmts = [db.prepare("DELETE FROM school_pr_guesses WHERE workspace_id = ?").bind(ws)];
	for (const [key, g] of guesses) {
		const at = key.lastIndexOf("#");
		stmts.push(
			db
				.prepare(
					"INSERT INTO school_pr_guesses (workspace_id, repo, number, issue_id, reason) VALUES (?, ?, ?, ?, ?)"
				)
				.bind(ws, key.slice(0, at), Number(key.slice(at + 1)), g.issueId, g.reason)
		);
	}
	for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
	const total = await db
		.prepare(
			`SELECT COUNT(*) AS n,
			   SUM(CASE WHEN EXISTS (SELECT 1 FROM school_pr_links l WHERE l.workspace_id = p.workspace_id AND l.repo = p.repo AND l.number = p.number)
			         OR EXISTS (SELECT 1 FROM school_pr_guesses g WHERE g.workspace_id = p.workspace_id AND g.repo = p.repo AND g.number = p.number)
			       THEN 1 ELSE 0 END) AS linked
			 FROM school_prs p WHERE p.workspace_id = ?`
		)
		.bind(ws)
		.first<{ n: number; linked: number | null }>();
	const n = total?.n ?? 0;
	const linked = total?.linked ?? 0;
	return { prs: n, linked, unlinked: n - linked };
}
