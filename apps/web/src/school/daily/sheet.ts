// The end screen's "管理簿へ入れる" (fork-only): leave a request for the day, wait for the relay on mini
// to write it into the school's DS sheet, then open the rows it wrote. The same one press as the current board.

export const SHEET_POLL_MS = 2000;
export const SHEET_WAIT_MS = 90_000;

type Result = {
	ok: boolean;
	error?: string;
	message?: string;
	tab?: string;
	firstRow?: number;
	lastRow?: number;
	spreadsheetId?: string;
	gid?: number;
};
type Job = { id: string; state: string; result?: Result };

const ID = /^[A-Za-z0-9_-]{20,100}$/;
/** The URL of the first row written (the relay returns the sheet's id and the tab's gid; only their shape is checked). */
export function sheetLink(r: Result | undefined): string | null {
	const { spreadsheetId: id, gid, firstRow: row } = r ?? {};
	if (typeof id !== "string" || !ID.test(id)) return null;
	if (!Number.isSafeInteger(gid) || (gid as number) < 0) return null;
	if (!Number.isSafeInteger(row) || (row as number) < 1) return null;
	return `https://docs.google.com/spreadsheets/d/${id}/edit?gid=${gid}#gid=${gid}&range=A${row}`;
}

const rowsOf = (r: Result) =>
	r.firstRow === undefined
		? ""
		: r.firstRow === r.lastRow || r.lastRow === undefined
			? `${r.firstRow} 行目`
			: `${r.firstRow}〜${r.lastRow} 行目`;

export interface SheetDeps {
	post: (body: Record<string, unknown>) => Promise<{ job: Job; skipped?: number }>;
	get: (id: string) => Promise<{ job: Job | null }>;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
}

/** One press: returns what to tell the person, and the link to open when the rows went in. */
export async function putInSheet(
	date: string,
	deps: SheetDeps
): Promise<{ ok: boolean; text: string; link?: string | null }> {
	const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
	const now = deps.now ?? Date.now;
	const { job, skipped = 0 } = await deps.post({ requestId: crypto.randomUUID(), date });
	const left = skipped ? `（管理簿に名前の無い ${skipped} 人は入れていません）` : "";
	const end = now() + SHEET_WAIT_MS;
	let cur: Job | null = job;
	while (cur && (cur.state === "pending" || cur.state === "working")) {
		if (now() >= end)
			return {
				ok: false,
				text: "管理簿へ入れる頼みを置きました。まだ入っていません。少し後で管理簿を見てください。",
			};
		await sleep(SHEET_POLL_MS);
		cur = (await deps.get(job.id)).job;
	}
	const r = cur?.result;
	if (cur?.state === "done" && r?.ok)
		return {
			ok: true,
			text: `管理簿に入れました${r.tab || rowsOf(r) ? `（${[r.tab, rowsOf(r)].filter(Boolean).join(" の ")}）` : ""}${left}`,
			link: sheetLink(r),
		};
	if (cur?.state === "unknown")
		return { ok: false, text: "入ったか分かりません。管理簿を見て確かめてください。" };
	return {
		ok: false,
		text: r?.message || "管理簿へ入れられませんでした。もう一度押してください。",
	};
}
