import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { USAGE_CACHE_KEY } from "../services/resource-limits";
import { authHeaders, seedIssue, seedProjectFixture, seedWorkspaceRoles } from "./helpers";

describe("Resource limits API", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		await env.KV.delete(USAGE_CACHE_KEY);
		const email = `deploy-admin-${crypto.randomUUID().slice(0, 8)}@example.test`;
		const previous = env.ADMIN_EMAILS;
		env.ADMIN_EMAILS = email;
		onTestFinished(() => {
			env.ADMIN_EMAILS = previous;
		});
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({
			role: "owner",
			email,
		}));
	});

	async function getLimits(authToken: string, authSlug: string) {
		return SELF.fetch("http://localhost/api/admin/resource-limits", {
			headers: authHeaders(authToken, authSlug),
		});
	}

	type LimitsBody = {
		generatedAt: number;
		limitsAsOf: string;
		limitsSources: Record<string, string>;
		resources: Array<{
			id: string;
			name: string;
			binding: string | null;
			usage: Record<string, unknown> | null;
			usageNote: string | null;
			limits: Array<{ label: string; value: string }>;
		}>;
	};

	it("GET returns live usage next to Free-plan limits", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "Counted issue" });

		const res = await getLimits(token, slug);
		expect(res.status).toBe(200);
		const body = (await res.json()) as LimitsBody;
		expect(body.limitsAsOf).toBe("2026-12-02");
		expect(body.generatedAt).toBeGreaterThan(0);

		const byId = new Map(body.resources.map((r) => [r.id, r]));
		expect([...byId.keys()]).toEqual([
			"workers",
			"d1",
			"kv",
			"kv-oauth",
			"r2",
			"durable-objects",
			"access",
		]);

		// D1: the seeded issue shows up in the per-table counts.
		const d1 = byId.get("d1");
		const d1Usage = d1?.usage as unknown as {
			tables: Array<{ name: string; rows: number }>;
			totalRows: number;
			sizeBytes: number | null;
		};
		expect(d1Usage.totalRows).toBeGreaterThan(0);
		expect(d1Usage.tables.find((t) => t.name === "issues")?.rows).toBe(1);
		expect(d1Usage.tables.find((t) => t.name === "projects")?.rows).toBe(1);
		expect(d1?.limits.find((l) => l.label === "Rows read")?.value).toBe("5,000,000 / day");
		expect(d1?.limits.find((l) => l.label === "Database size")?.value).toBe("500 MB");

		// D1 size: the Worker cannot measure it (PRAGMA page_count is not in
		// D1's supported list), so the card must carry the honest note
		// instead of a measured-looking figure — whichever the environment
		// reports, the two fields must agree.
		if (d1Usage.sizeBytes === null) {
			expect(d1?.usageNote).toMatch(/not visible from inside the Worker/);
		} else {
			expect(d1?.usageNote).toBeNull();
		}

		// KV + R2: measured live (empty in a fresh test worker, but present).
		const kv = byId.get("kv");
		const kvUsage = kv?.usage as unknown as { keys: number; truncated: boolean };
		expect(typeof kvUsage.keys).toBe("number");
		expect(kvUsage.truncated).toBe(false);
		expect(kv?.limits.find((l) => l.label === "Keys read")?.value).toBe("100,000 / day");

		const r2 = byId.get("r2");
		const r2Usage = r2?.usage as unknown as { objects: number; totalBytes: number };
		expect(r2Usage.objects).toBe(0);
		expect(r2Usage.totalBytes).toBe(0);
		expect(r2?.limits.find((l) => l.label === "Storage")?.value).toBe("10 GB-month / month");

		// Workers: limits known, usage honestly unmeasurable from inside.
		const workers = byId.get("workers");
		expect(workers?.usage).toBeNull();
		expect(workers?.usageNote).toMatch(/not visible from inside the Worker/);
		expect(workers?.limits.find((l) => l.label === "Requests")?.value).toBe("100,000 / day");

		// Durable Objects + Access: same shape.
		expect(byId.get("durable-objects")?.usage).toBeNull();
		expect(byId.get("durable-objects")?.limits.find((l) => l.label === "Requests")?.value).toBe(
			"100,000 / day"
		);
		expect(byId.get("access")?.usage).toBeNull();
		expect(byId.get("access")?.limits.find((l) => l.label === "Users")?.value).toBe("50");

		// The OAuth KV namespace is not bound to the Worker, so its usage is null.
		expect(byId.get("kv-oauth")?.usage).toBeNull();
		expect(byId.get("kv-oauth")?.usageNote).toMatch(/not bound to it/);
	});

	it("serves later visits from the KV cache instead of re-counting every table", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "Before first visit" });
		const first = (await (await getLimits(token, slug)).json()) as LimitsBody;
		await seedIssue(workspaceId, projectId, userId, { title: "After first visit" });
		const second = (await (await getLimits(token, slug)).json()) as LimitsBody;

		const issueRows = (b: LimitsBody) => {
			const usage = b.resources.find((r) => r.id === "d1")?.usage as unknown as
				| { tables: Array<{ name: string; rows: number }> }
				| undefined;
			return usage?.tables.find((t) => t.name === "issues")?.rows;
		};
		expect(issueRows(first)).toBeGreaterThan(0);
		expect(issueRows(second)).toBe(issueRows(first));
		expect(second.generatedAt).toBe(first.generatedAt);
		expect(await env.KV.get(USAGE_CACHE_KEY)).not.toBeNull();
	});

	it("refuses a workspace owner who is not a deployment admin", async () => {
		const other = await seedProjectFixture({ role: "owner" });
		const res = await getLimits(other.token, other.slug);
		expect(res.status).toBe(403);
		expect(await env.KV.get(USAGE_CACHE_KEY)).toBeNull();
	});

	it("refuses non-admin roles", async () => {
		const roles = await seedWorkspaceRoles();
		const memberRes = await getLimits(roles.member.token, roles.workspace.slug);
		expect(memberRes.status).toBe(403);
		const viewerRes = await getLimits(roles.viewer.token, roles.workspace.slug);
		expect(viewerRes.status).toBe(403);
	});
});
