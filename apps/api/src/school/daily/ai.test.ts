import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { ServiceCtx } from "../../services/types";
import {
	AI_DAILY_LIMIT,
	AI_MODEL,
	type AiEnv,
	aiConfigured,
	buildPrompt,
	items,
	runAi,
} from "./ai";

// Made-up speech only.
const ctxOf = (role = "member") =>
	({ kv: env.KV, workspaceId: crypto.randomUUID(), role }) as unknown as ServiceCtx;

function fakeEnv(answer: unknown, { budgetOk = true, neurons = 12 } = {}) {
	const run = vi.fn(async () => ({
		usage: { neurons },
		choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }],
	}));
	const reserve = vi.fn(async () => ({ ok: budgetOk }));
	const settle = vi.fn(async () => {});
	const e: AiEnv = { AI: { run }, SCHOOL_AI_BUDGET: { getByName: () => ({ reserve, settle }) } };
	return { env: e, run, reserve, settle };
}

describe("daily AI", () => {
	it("is on only with both the model and the budget", () => {
		expect(aiConfigured({})).toBe(false);
		expect(aiConfigured({ AI: { run: async () => ({}) } })).toBe(false);
		expect(aiConfigured(fakeEnv({}).env)).toBe(true);
	});

	it("builds each mode's prompt with the data inside tags", () => {
		const t = buildPrompt({
			mode: "tidy",
			name: "テスト花子",
			transcript: "昨日は画面の <b> を直しました",
			terms: "ハルト",
		});
		expect(t.prompt).toContain("<member>テスト花子</member>");
		expect(t.prompt).toContain("画面の ＜b＞ を直しました");
		expect(t.prompt).toContain("<terms>");
		expect(() => buildPrompt({ mode: "tidy" })).toThrow();
		expect(() => buildPrompt({ mode: "memo", transcript: "連絡" })).toThrow();
		expect(buildPrompt({ mode: "memo", phase: "teacher", transcript: "連絡" }).prompt).toContain(
			"先生の講評"
		);
		expect(buildPrompt({ mode: "suggest", plan: "一覧を作る" }).prompt).toContain("<plan>");
		expect(() => buildPrompt({ mode: "other" })).toThrow();
		expect(() => buildPrompt({ mode: "tidy", transcript: "x".repeat(16_001) })).toThrow();
	});

	it("turns item lists into lines and drops empty items", () => {
		expect(items(["・一覧を作った", "  ", "特にないです", "テストを書く"])).toBe(
			"一覧を作った\nテストを書く"
		);
		expect(items("そのまま")).toBe("そのまま");
		expect(items(3)).toBe("");
	});

	it("reserves the budget before calling, then settles with the real neurons", async () => {
		const f = fakeEnv({ yesterday: ["一覧を作った"], today: ["テストを書く"], blockers: [] });
		const out = await runAi(ctxOf(), f.env, { mode: "tidy", transcript: "一覧を作りました" });
		expect(out.result).toEqual({ yesterday: "一覧を作った", today: "テストを書く", blockers: "" });
		expect(f.reserve).toHaveBeenCalledOnce();
		expect(f.run).toHaveBeenCalledWith(AI_MODEL, expect.objectContaining({ max_tokens: 1200 }));
		const estimate = (f.reserve.mock.calls[0] as unknown as [string, number])[1];
		expect(f.settle).toHaveBeenCalledWith(expect.any(String), estimate, 12);
	});

	it("does not call the model when the budget is used up", async () => {
		const f = fakeEnv({}, { budgetOk: false });
		await expect(runAi(ctxOf(), f.env, { mode: "warm" })).rejects.toThrow();
		expect(f.run).not.toHaveBeenCalled();
	});

	it("counts calls per workspace per day and stops at the limit", async () => {
		const f = fakeEnv({ ok: true });
		const ctx = ctxOf();
		const now = Date.parse("2026-12-14T00:00:00Z");
		await env.KV.put(`school-daily:ai:${ctx.workspaceId}:2026-12-14`, String(AI_DAILY_LIMIT - 1));
		await expect(runAi(ctx, f.env, { mode: "warm" }, now)).resolves.toBeTruthy();
		await expect(runAi(ctx, f.env, { mode: "warm" }, now)).rejects.toThrow();
		expect(f.run).toHaveBeenCalledOnce();
	});

	it("refuses viewers and answers 404 while AI is not set up", async () => {
		await expect(runAi(ctxOf("viewer"), fakeEnv({}).env, { mode: "warm" })).rejects.toThrow(
			"Insufficient"
		);
		await expect(runAi(ctxOf(), {}, { mode: "warm" })).rejects.toThrow("not set up");
	});

	it("returns memo items as a list", async () => {
		const f = fakeEnv({ items: ["金曜までに資料を出す", "なし"] });
		const out = await runAi(ctxOf(), f.env, {
			mode: "memo",
			phase: "general",
			transcript: "金曜までに資料",
		});
		expect(out.result).toEqual({ items: ["金曜までに資料を出す"] });
	});
});
