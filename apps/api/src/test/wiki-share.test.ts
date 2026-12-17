import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { authHeaders, hashToken, seedGroupGrant, seedProject, seedWorkspaceRoles } from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

type Roles = Awaited<ReturnType<typeof seedWorkspaceRoles>>;
type Principal = Roles["owner"];

describe("Wiki public share links", () => {
	let roles: Roles;
	let slug: string;
	let defaultProjectId: string;

	const api = async (who: Principal, path: string, method = "GET", body?: unknown) => {
		await resetRateLimits();
		return SELF.fetch(`http://localhost${path}`, {
			method,
			headers: authHeaders(who.token, slug),
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	};

	const createPage = async (title: string, projectId?: string) => {
		const res = await api(roles.owner, "/api/wiki", "POST", {
			title,
			content: `body of ${title}`,
			projectId: projectId ?? defaultProjectId,
		});
		return (await res.json()) as { id: string; slug: string };
	};

	const share = async (who: Principal, pageSlug: string) => {
		const res = await api(who, `/api/wiki/${pageSlug}/share`, "POST");
		return { res, body: (await res.json()) as { token: string; url: string; expiresAt: number } };
	};

	beforeEach(async () => {
		await resetRateLimits();
		roles = await seedWorkspaceRoles();
		slug = roles.workspace.slug;
		defaultProjectId = (await seedProject(roles.workspace.id, "DEF")).id;
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, defaultProjectId, "member");
		await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, defaultProjectId, "viewer");
	});

	it("an editor creates a link and the anonymous GET returns the wiki page", async () => {
		const page = await createPage("Public Runbook");
		const { res, body } = await share(roles.member, page.slug);
		expect(res.status).toBe(201);
		expect(body.token).toHaveLength(32);
		expect(body.url).toBe(`/share/${body.token}`);
		expect(body.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));

		const pub = await SELF.fetch(`http://localhost/api/share/${body.token}`);
		expect(pub.status).toBe(200);
		const data = (await pub.json()) as {
			kind: string;
			title: string;
			body: string;
			projectName: string | null;
			expires_at: number;
		};
		expect(data.kind).toBe("wiki");
		expect(data.title).toBe("Public Runbook");
		expect(data.body).toContain("body of Public Runbook");
		expect(data.projectName).toBe("Test Project");
		expect(data.expires_at).toBe(body.expiresAt);
	});

	it("stores only the hash of the token", async () => {
		const page = await createPage("Hashed");
		const { body } = await share(roles.owner, page.slug);
		const row = await env.DB.prepare("SELECT id FROM wiki_share_tokens WHERE wiki_page_id = ?")
			.bind(page.id)
			.first<{ id: string }>();
		expect(row?.id).toBe(await hashToken(body.token));
	});

	it("a viewer cannot share or unshare (403)", async () => {
		const page = await createPage("Viewer Page");
		const created = await api(roles.viewer, `/api/wiki/${page.slug}/share`, "POST");
		expect(created.status).toBe(403);
		const removed = await api(roles.viewer, `/api/wiki/${page.slug}/share`, "DELETE");
		expect(removed.status).toBe(403);
	});

	it("a member without access to a project-scoped page gets 404", async () => {
		const project = await seedProject(roles.workspace.id);
		const page = await createPage("Secret Plans", project.id);
		const res = await api(roles.member, `/api/wiki/${page.slug}/share`, "POST");
		expect(res.status).toBe(404);
	});

	it("revoking makes the public GET return 404", async () => {
		const page = await createPage("Revocable");
		const { body } = await share(roles.owner, page.slug);
		const del = await api(roles.owner, `/api/wiki/${page.slug}/share`, "DELETE");
		expect(del.status).toBe(200);
		expect(await del.json()).toEqual({ ok: true });
		const pub = await SELF.fetch(`http://localhost/api/share/${body.token}`);
		expect(pub.status).toBe(404);
	});

	it("sharing a trashed page is 404, and trashing a shared page kills the link", async () => {
		const trashed = await createPage("Trashed Before");
		await api(roles.owner, `/api/wiki/${trashed.slug}`, "DELETE");
		const res = await api(roles.owner, `/api/wiki/${trashed.slug}/share`, "POST");
		expect(res.status).toBe(404);

		const live = await createPage("Trashed After");
		const { body } = await share(roles.owner, live.slug);
		await api(roles.owner, `/api/wiki/${live.slug}`, "DELETE");
		const pub = await SELF.fetch(`http://localhost/api/share/${body.token}`);
		expect(pub.status).toBe(404);
	});

	it("an expired token returns 404", async () => {
		const page = await createPage("Expired");
		const now = Math.floor(Date.now() / 1000);
		const expired = "00000000000000000000000000000002";
		await env.DB.prepare(
			"INSERT INTO wiki_share_tokens (id, wiki_page_id, workspace_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
		)
			.bind(
				await hashToken(expired),
				page.id,
				roles.workspace.id,
				roles.owner.user.id,
				now - 1,
				now - 86400
			)
			.run();
		const pub = await SELF.fetch(`http://localhost/api/share/${expired}`);
		expect(pub.status).toBe(404);
	});

	it("404s once the creator is removed from the workspace", async () => {
		const page = await createPage("Creator Gone");
		const { body } = await share(roles.member, page.slug);
		await env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
			.bind(roles.workspace.id, roles.member.user.id)
			.run();
		const pub = await SELF.fetch(`http://localhost/api/share/${body.token}`);
		expect(pub.status).toBe(404);
	});

	it("404s once the page's project is archived", async () => {
		const project = await seedProject(roles.workspace.id);
		const page = await createPage("Project Page", project.id);
		const { body } = await share(roles.owner, page.slug);
		const live = await SELF.fetch(`http://localhost/api/share/${body.token}`);
		expect(((await live.json()) as { projectName: string }).projectName).toBe("Test Project");
		await env.DB.prepare("UPDATE projects SET archived_at = ? WHERE id = ?")
			.bind(Math.floor(Date.now() / 1000), project.id)
			.run();
		const pub = await SELF.fetch(`http://localhost/api/share/${body.token}`);
		expect(pub.status).toBe(404);
	});

	const status = async (who: Principal, pageSlug: string) => {
		const res = await api(who, `/api/wiki/${pageSlug}/share`);
		return { res, body: (await res.json()) as { expiresAt: number | null } };
	};

	const tokenCount = async (pageId: string) =>
		(
			await env.DB.prepare("SELECT COUNT(*) AS n FROM wiki_share_tokens WHERE wiki_page_id = ?")
				.bind(pageId)
				.first<{ n: number }>()
		)?.n;

	it("GET share status is null before sharing, set after, and null after revoke", async () => {
		const page = await createPage("Status Page");
		expect((await status(roles.owner, page.slug)).body).toEqual({ expiresAt: null });
		const { body } = await share(roles.owner, page.slug);
		expect((await status(roles.owner, page.slug)).body).toEqual({ expiresAt: body.expiresAt });
		await api(roles.owner, `/api/wiki/${page.slug}/share`, "DELETE");
		expect((await status(roles.owner, page.slug)).body).toEqual({ expiresAt: null });
	});

	it("GET share status is null once the creator was removed from the workspace", async () => {
		const page = await createPage("Status Creator Gone");
		await share(roles.member, page.slug);
		await env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
			.bind(roles.workspace.id, roles.member.user.id)
			.run();
		expect((await status(roles.owner, page.slug)).body).toEqual({ expiresAt: null });
	});

	it("GET share status is 403 for a viewer and 404 for a member without project access", async () => {
		const page = await createPage("Status Viewer");
		expect((await status(roles.viewer, page.slug)).res.status).toBe(403);
		const project = await seedProject(roles.workspace.id);
		const secret = await createPage("Status Secret", project.id);
		expect((await status(roles.member, secret.slug)).res.status).toBe(404);
	});

	it("a project member with a read-only grant gets 403 on POST", async () => {
		const project = await seedProject(roles.workspace.id);
		const page = await createPage("Read Only Grant", project.id);
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, project.id, "viewer");
		const res = await api(roles.member, `/api/wiki/${page.slug}/share`, "POST");
		expect(res.status).toBe(403);
	});

	it("a page in another workspace cannot be shared, revoked or status-read, by slug or id", async () => {
		const other = await seedWorkspaceRoles();
		const otherProject = await seedProject(other.workspace.id, "OTH");
		const created = await SELF.fetch("http://localhost/api/wiki", {
			method: "POST",
			headers: authHeaders(other.owner.token, other.workspace.slug),
			body: JSON.stringify({
				title: "Other Workspace Page",
				content: "x",
				projectId: otherProject.id,
			}),
		});
		const otherPage = (await created.json()) as { id: string; slug: string };
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			"INSERT INTO wiki_share_tokens (id, wiki_page_id, workspace_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
		)
			.bind(
				await hashToken("00000000000000000000000000000003"),
				otherPage.id,
				other.workspace.id,
				other.owner.user.id,
				now + 1000,
				now
			)
			.run();

		for (const ref of [otherPage.slug, otherPage.id]) {
			expect((await api(roles.owner, `/api/wiki/${ref}/share`, "POST")).status).toBe(404);
			expect((await api(roles.owner, `/api/wiki/${ref}/share`, "DELETE")).status).toBe(404);
			expect((await api(roles.owner, `/api/wiki/${ref}/share`)).status).toBe(404);
		}
		expect(await tokenCount(otherPage.id)).toBe(1);
	});

	it("trashing then undeleting a page leaves the link dead and status null", async () => {
		const page = await createPage("Trash Undelete");
		const { body } = await share(roles.owner, page.slug);
		await api(roles.owner, `/api/wiki/${page.slug}`, "DELETE");
		expect(await tokenCount(page.id)).toBe(0);
		const undelete = await api(roles.owner, `/api/wiki/trash/${page.id}/undelete`, "POST");
		expect(undelete.status).toBe(200);
		expect((await SELF.fetch(`http://localhost/api/share/${body.token}`)).status).toBe(404);
		expect((await status(roles.owner, page.slug)).body).toEqual({ expiresAt: null });
	});

	it("cascade-trashing a parent deletes the child's share tokens", async () => {
		const parent = await createPage("Cascade Parent");
		const childRes = await api(roles.owner, "/api/wiki", "POST", {
			title: "Cascade Child",
			content: "c",
			parentId: parent.id,
			projectId: defaultProjectId,
		});
		const child = (await childRes.json()) as { id: string; slug: string };
		await share(roles.owner, child.slug);
		await api(roles.owner, `/api/wiki/${parent.slug}?cascade=true`, "DELETE");
		expect(await tokenCount(child.id)).toBe(0);
	});

	it("purging a page from trash removes its share tokens", async () => {
		const page = await createPage("Purge Me");
		await share(roles.owner, page.slug);
		await env.DB.prepare("UPDATE wiki_pages SET deleted_at = ? WHERE id = ?")
			.bind(1000, page.id)
			.run();
		const purge = await api(roles.owner, "/api/wiki/purge-trash", "POST");
		expect(purge.status).toBe(200);
		expect(await tokenCount(page.id)).toBe(0);
	});

	it("deleting the project removes its pages' share tokens", async () => {
		const project = await seedProject(roles.workspace.id);
		const page = await createPage("Project Doomed", project.id);
		await share(roles.owner, page.slug);
		expect(await tokenCount(page.id)).toBe(1);
		const del = await api(roles.owner, `/api/projects/${project.id}`, "DELETE");
		expect(del.status).toBe(200);
		expect(await tokenCount(page.id)).toBe(0);
	});

	it("serves the workspace logo for a live wiki token and 404s after revoke", async () => {
		const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const form = new FormData();
		form.append("file", new File([pngBytes], "logo.png", { type: "image/png" }));
		const upload = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			method: "POST",
			headers: { Authorization: `Bearer ${roles.owner.token}`, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(upload.status).toBe(201);

		const page = await createPage("Logo Page");
		const { body } = await share(roles.owner, page.slug);
		const data = (await (await SELF.fetch(`http://localhost/api/share/${body.token}`)).json()) as {
			brand: { logoUrl: string | null };
		};
		expect(data.brand.logoUrl).toBe(`/api/share/${body.token}/logo`);
		const logo = await SELF.fetch(`http://localhost${data.brand.logoUrl}`);
		expect(logo.status).toBe(200);
		expect(logo.headers.get("Content-Type")).toBe("image/png");
		expect(new Uint8Array(await logo.arrayBuffer())).toEqual(pngBytes);

		await api(roles.owner, `/api/wiki/${page.slug}/share`, "DELETE");
		const gone = await SELF.fetch(`http://localhost/api/share/${body.token}/logo`);
		expect(gone.status).toBe(404);
	});

	it("the public wiki payload has exactly the expected keys", async () => {
		const page = await createPage("Keys Page");
		const { body } = await share(roles.owner, page.slug);
		const data = (await (
			await SELF.fetch(`http://localhost/api/share/${body.token}`)
		).json()) as object;
		expect(Object.keys(data).sort()).toEqual([
			"body",
			"brand",
			"expires_at",
			"kind",
			"projectName",
			"title",
			"updatedAt",
		]);
	});

	it("a saved draft is not served on the public link", async () => {
		const page = await createPage("Draft Page");
		const { body } = await share(roles.owner, page.slug);
		const save = await api(roles.owner, `/api/wiki/${page.slug}/draft`, "PUT", {
			title: "Draft Page",
			content: "unpublished draft content",
			baseRevisionId: null,
		});
		expect(save.status).toBe(200);
		const data = (await (await SELF.fetch(`http://localhost/api/share/${body.token}`)).json()) as {
			body: string;
		};
		expect(data.body).toBe("body of Draft Page");
	});

	it("does not expose share tools over MCP", async () => {
		const res = await SELF.fetch(`http://localhost/mcp/${roles.workspace.id}`, {
			method: "POST",
			headers: authHeaders(roles.owner.token, slug),
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		const json = (await res.json()) as { result: { tools: Array<{ name: string }> } };
		const names = json.result.tools.map((t) => t.name);
		expect(names).not.toContain("share_wiki_page");
		expect(names).not.toContain("unshare_wiki_page");
	});
});
