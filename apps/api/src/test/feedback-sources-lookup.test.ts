import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
	authHeaders,
	seedGroupGrant,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedToken,
	seedUser,
} from "./helpers";

async function createSource(f: Readonly<{ projectId: string; token: string; slug: string }>) {
	const res = await SELF.fetch(`http://localhost/api/projects/${f.projectId}/feedback-sources`, {
		method: "POST",
		headers: authHeaders(f.token, f.slug),
		body: JSON.stringify({ name: "Onboarding survey" }),
	});
	const { id } = (await res.json()) as { id: string };
	return id;
}

async function seedFeedbackRow(
	sourceId: string,
	workspaceId: string,
	projectId: string,
	opts: Readonly<{ createdAt?: number }> = {}
): Promise<string> {
	const id = crypto.randomUUID();
	const createdAt = opts.createdAt ?? Math.floor(Date.now() / 1000);
	await env.DB.prepare(
		`INSERT INTO feedback
       (id, source_id, workspace_id, project_id, rating, rating_scale, body, app_version, status, created_at)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, 'new', ?)`
	)
		.bind(id, sourceId, workspaceId, projectId, createdAt)
		.run();
	return id;
}

describe("GET /api/feedback-sources/:sourceId (PROJ-724)", () => {
	it("returns the source including projectId", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const sourceId = await createSource(f);

		const res = await SELF.fetch(`http://localhost/api/feedback-sources/${sourceId}`, {
			headers: authHeaders(f.token, f.slug),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: string; projectId: string; name: string };
		expect(body.id).toBe(sourceId);
		expect(body.projectId).toBe(f.projectId);
		expect(body.name).toBe("Onboarding survey");
	});

	it("404s for an unknown sourceId", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const res = await SELF.fetch(`http://localhost/api/feedback-sources/${crypto.randomUUID()}`, {
			headers: authHeaders(f.token, f.slug),
		});
		expect(res.status).toBe(404);
	});

	it("404s (not leaks) a source from another workspace", async () => {
		const owner = await seedProjectFixture({ role: "owner" });
		const sourceId = await createSource(owner);

		const outsider = await seedProjectFixture({ role: "owner" });
		const res = await SELF.fetch(`http://localhost/api/feedback-sources/${sourceId}`, {
			headers: authHeaders(outsider.token, outsider.slug),
		});
		expect(res.status).toBe(404);
	});
});

describe("GET /api/feedback-sources (workspace-wide, PROJ-724 follow-up)", () => {
	it("lists sources across all projects with project labels, totals, and last-seen", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const otherProject = await seedProject(f.workspaceId, "OTH");
		const sourceA = await createSource(f);
		const sourceB = await createSource({
			projectId: otherProject.id,
			token: f.token,
			slug: f.slug,
		});
		// Source A: two feedback rows (latest at createdAt 200); source B: one row.
		const now = Math.floor(Date.now() / 1000);
		await seedFeedbackRow(sourceA, f.workspaceId, f.projectId, { createdAt: 100 });
		await seedFeedbackRow(sourceA, f.workspaceId, f.projectId, { createdAt: 200 });
		await seedFeedbackRow(sourceB, f.workspaceId, otherProject.id, { createdAt: now });

		const res = await SELF.fetch("http://localhost/api/feedback-sources", {
			headers: authHeaders(f.token, f.slug),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Array<{
			id: string;
			name: string;
			projectId: string;
			projectName: string;
			totalCount: number;
			lastSeenAt: number;
		}>;
		expect(body).toHaveLength(2);
		const byId = new Map(body.map((s) => [s.id, s]));
		const a = byId.get(sourceA)!;
		expect(a.projectId).toBe(f.projectId);
		expect(a.projectName).toBe("Test Project");
		expect(a.totalCount).toBe(2);
		expect(a.lastSeenAt).toBe(200);
		const b = byId.get(sourceB)!;
		expect(b.projectId).toBe(otherProject.id);
		expect(b.projectName).toBe("Test Project");
		expect(b.totalCount).toBe(1);
		expect(b.lastSeenAt).toBe(now);
	});

	it("lists only sources in projects a non-admin can see, with the real token hint", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const hidden = await seedProject(f.workspaceId, "HID");
		const visibleSource = await createSource(f);
		await createSource({ projectId: hidden.id, token: f.token, slug: f.slug });

		const member = await seedUser(`fb-member-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(f.workspaceId, member.id, "member");
		await seedGroupGrant(f.workspaceId, member.id, f.projectId, "viewer");
		const memberToken = await seedToken(f.workspaceId, member.id);

		const res = await SELF.fetch("http://localhost/api/feedback-sources", {
			headers: authHeaders(memberToken, f.slug),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Array<{ id: string; tokenPreview: string | null }>;
		expect(body.map((s) => s.id)).toEqual([visibleSource]);
		expect(body[0].tokenPreview).toMatch(/^fbk_…[0-9a-f]{4}$/);
	});
});
