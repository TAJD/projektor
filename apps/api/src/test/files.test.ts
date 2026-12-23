import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	seedFixture,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedWorkspaceRoles,
	toolError,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

const ENTITY_ID = crypto.randomUUID();

async function mcpCall<T>(
	workspaceId: string,
	method: string,
	params: unknown,
	headers: Record<string, string>
): Promise<JsonRpcResult<T> | JsonRpcError> {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers,
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	return res.json();
}

async function mcpToolResult<T>(
	workspaceId: string,
	name: string,
	toolArgs: unknown,
	headers: Record<string, string>
): Promise<T> {
	const res = (await mcpCall<{ content: Array<{ text: string }> }>(
		workspaceId,
		"tools/call",
		{ name, arguments: toolArgs },
		headers
	)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
	return JSON.parse(res.result.content[0].text) as T;
}

function makeUploadRequest(
	token: string,
	slug: string,
	content = "hello world",
	filename = "test.txt"
) {
	const form = new FormData();
	form.append("file", new File([content], filename, { type: "text/plain" }));
	form.append("entityType", "issue");
	form.append("entityId", ENTITY_ID);
	return SELF.fetch("http://localhost/api/files", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"X-Workspace-Slug": slug,
		},
		body: form,
	});
}

describe("Files API", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let userId: string;

	beforeEach(async () => {
		const fixture = await seedFixture();
		token = fixture.token;
		slug = fixture.workspace.slug;
		workspaceId = fixture.workspace.id;
		userId = fixture.user.id;
	});

	it("GET /api/files lists attachments for an entity", async () => {
		// Upload two files for the same entity
		await makeUploadRequest(token, slug, "content a", "a.txt");
		await makeUploadRequest(token, slug, "content b", "b.txt");

		const res = await SELF.fetch(
			`http://localhost/api/files?entityType=issue&entityId=${ENTITY_ID}`,
			{ headers: authHeaders(token, slug) }
		);
		expect(res.status).toBe(200);
		const list = (await res.json()) as Array<{
			id: string;
			filename: string;
			contentType: string;
			size: number;
			createdAt: number;
		}>;
		expect(list).toHaveLength(2);
		expect(list.map((f) => f.filename).sort()).toEqual(["a.txt", "b.txt"]);
		expect(list[0]).toMatchObject({ contentType: "text/plain" });
	});

	it("GET /api/files returns 400 for missing entityId", async () => {
		const res = await SELF.fetch("http://localhost/api/files?entityType=issue", {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(400);
	});

	it("GET /api/files returns empty array when no attachments exist", async () => {
		const res = await SELF.fetch(
			`http://localhost/api/files?entityType=issue&entityId=${crypto.randomUUID()}`,
			{ headers: authHeaders(token, slug) }
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});

	it("POST /api/files uploads and returns file metadata", async () => {
		const res = await makeUploadRequest(token, slug);
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			id: string;
			filename: string;
			contentType: string;
			size: number;
		};
		expect(body.id).toBeTruthy();
		expect(body.filename).toBe("test.txt");
		expect(body.contentType).toBe("text/plain");
		expect(body.size).toBe("hello world".length);
	});

	it("GET /api/files/:id returns the uploaded content", async () => {
		const uploadRes = await makeUploadRequest(token, slug, "round-trip content", "data.txt");
		const { id } = (await uploadRes.json()) as { id: string };

		const getRes = await SELF.fetch(`http://localhost/api/files/${id}`, {
			headers: authHeaders(token, slug),
		});
		expect(getRes.status).toBe(200);
		// text/plain is not in the inline allowlist — served as octet-stream to prevent XSS
		expect(getRes.headers.get("Content-Type")).toBe("application/octet-stream");
		expect(getRes.headers.get("Content-Disposition")).toContain("attachment");
		expect(getRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
		const text = await getRes.text();
		expect(text).toBe("round-trip content");
	});

	it("GET /api/files/:id serves images inline with their original content type", async () => {
		const form = new FormData();
		// 1x1 transparent GIF
		const gifBytes = new Uint8Array([
			0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0xff, 0xff,
			0xff, 0x00, 0x00, 0x00, 0x21, 0xf9, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00,
			0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
		]);
		form.append("file", new File([gifBytes], "img.gif", { type: "image/gif" }));
		form.append("entityType", "issue");
		form.append("entityId", ENTITY_ID);
		const uploadRes = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "X-Workspace-Slug": slug },
			body: form,
		});
		const { id } = (await uploadRes.json()) as { id: string };

		const getRes = await SELF.fetch(`http://localhost/api/files/${id}`, {
			headers: authHeaders(token, slug),
		});
		expect(getRes.status).toBe(200);
		expect(getRes.headers.get("Content-Type")).toBe("image/gif");
		expect(getRes.headers.get("Content-Disposition")).toContain("inline");
	});

	it("GET /api/files/:id/metadata returns the attachment metadata", async () => {
		const uploadRes = await makeUploadRequest(token, slug, "meta content", "meta.txt");
		const { id } = (await uploadRes.json()) as { id: string };

		const res = await SELF.fetch(`http://localhost/api/files/${id}/metadata`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { id: string; filename: string; contentType: string };
		expect(body.id).toBe(id);
		expect(body.filename).toBe("meta.txt");
		expect(body.contentType).toBe("text/plain");
	});

	it("GET /api/files/:id/metadata returns 404 for an unknown id", async () => {
		const res = await SELF.fetch(`http://localhost/api/files/${crypto.randomUUID()}/metadata`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(404);
	});

	it("DELETE /api/files/:id removes the file", async () => {
		const uploadRes = await makeUploadRequest(token, slug);
		const { id } = (await uploadRes.json()) as { id: string };

		const delRes = await SELF.fetch(`http://localhost/api/files/${id}`, {
			method: "DELETE",
			headers: authHeaders(token, slug),
		});
		expect(delRes.status).toBe(204);

		const getRes = await SELF.fetch(`http://localhost/api/files/${id}`, {
			headers: authHeaders(token, slug),
		});
		expect(getRes.status).toBe(404);
	});

	// PROJ-494: an inline <img> tag rendering an attachment in wiki content can't set a
	// custom X-Workspace-Slug header, so GET falls back to a `?workspace=` query param.
	it("GET /api/files/:id resolves the workspace from a ?workspace= query param when no header is sent", async () => {
		const uploadRes = await makeUploadRequest(token, slug, "query-param content", "q.txt");
		const { id } = (await uploadRes.json()) as { id: string };

		const getRes = await SELF.fetch(`http://localhost/api/files/${id}?workspace=${slug}`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(getRes.status).toBe(200);
		expect(await getRes.text()).toBe("query-param content");
	});

	it("GET /api/files/:id via ?workspace= still 404s for a file in a different workspace", async () => {
		const uploadRes = await makeUploadRequest(token, slug, "content", "q2.txt");
		const { id } = (await uploadRes.json()) as { id: string };

		const other = await seedFixture();
		const getRes = await SELF.fetch(
			`http://localhost/api/files/${id}?workspace=${other.workspace.slug}`,
			{
				headers: { Authorization: `Bearer ${other.token}` },
			}
		);
		expect(getRes.status).toBe(404);
	});

	it("POST /api/files does not honor ?workspace= — the header is still required", async () => {
		const form = new FormData();
		form.append("file", new File(["data"], "f.txt", { type: "text/plain" }));
		form.append("entityType", "issue");
		form.append("entityId", ENTITY_ID);
		const res = await SELF.fetch(`http://localhost/api/files?workspace=${slug}`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}` },
			body: form,
		});
		expect(res.status).toBe(400);
	});

	it("GET /api/files/:id returns 404 for a different workspace", async () => {
		const uploadRes = await makeUploadRequest(token, slug);
		const { id } = (await uploadRes.json()) as { id: string };

		// Second workspace — different member
		const other = await seedFixture();

		const getRes = await SELF.fetch(`http://localhost/api/files/${id}`, {
			headers: authHeaders(other.token, other.workspace.slug),
		});
		expect(getRes.status).toBe(404);
	});

	it("DELETE /api/files/:id returns 404 when accessed from a different workspace", async () => {
		const uploadRes = await makeUploadRequest(token, slug);
		const { id } = (await uploadRes.json()) as { id: string };

		const other = await seedFixture();

		const delRes = await SELF.fetch(`http://localhost/api/files/${id}`, {
			method: "DELETE",
			headers: authHeaders(other.token, other.workspace.slug),
		});
		expect(delRes.status).toBe(404);
	});

	it("POST /api/files rejects unauthenticated requests", async () => {
		const form = new FormData();
		form.append("file", new File(["data"], "f.txt", { type: "text/plain" }));
		form.append("entityType", "issue");
		form.append("entityId", ENTITY_ID);
		const res = await SELF.fetch("http://localhost/api/files", { method: "POST", body: form });
		expect(res.status).toBe(401);
	});

	it("POST /api/files rejects invalid entityType", async () => {
		const form = new FormData();
		form.append("file", new File(["data"], "f.txt", { type: "text/plain" }));
		form.append("entityType", "project");
		form.append("entityId", ENTITY_ID);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
			},
			body: form,
		});
		expect(res.status).toBe(400);
	});

	it("POST /api/files rejects disallowed content type (text/html) → 415", async () => {
		const form = new FormData();
		form.append("file", new File(["<html>evil</html>"], "evil.html", { type: "text/html" }));
		form.append("entityType", "issue");
		form.append("entityId", ENTITY_ID);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(res.status).toBe(415);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("File type not allowed");
	});

	it("POST /api/files rejects empty content type → 415", async () => {
		const form = new FormData();
		form.append("file", new File(["data"], "noext", { type: "" }));
		form.append("entityType", "issue");
		form.append("entityId", ENTITY_ID);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(res.status).toBe(415);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("File type not allowed");
	});

	it("POST /api/files rejects a file over 50 MB → 413", async () => {
		const big = new Uint8Array(50 * 1024 * 1024 + 1);
		const form = new FormData();
		form.append("file", new File([big], "big.png", { type: "image/png" }));
		form.append("entityType", "issue");
		form.append("entityId", ENTITY_ID);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(res.status).toBe(413);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("File too large (max 50 MB)");
	});

	it("POST /api/files accepts wiki_page entityType", async () => {
		const wikiPageId = crypto.randomUUID();
		const form = new FormData();
		form.append("file", new File(["wiki content"], "wiki.txt", { type: "text/plain" }));
		form.append("entityType", "wiki_page");
		form.append("entityId", wikiPageId);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: string; filename: string };
		expect(body.filename).toBe("wiki.txt");

		// Can list the attachment back
		const listRes = await SELF.fetch(
			`http://localhost/api/files?entityType=wiki_page&entityId=${wikiPageId}`,
			{ headers: authHeaders(token, slug) }
		);
		expect(listRes.status).toBe(200);
		const list = (await listRes.json()) as Array<{ filename: string }>;
		expect(list).toHaveLength(1);
		expect(list[0].filename).toBe("wiki.txt");
	});

	it("POST /api/files rejects when workspace quota would be exceeded → 413", async () => {
		const QUOTA = 1024 * 1024 * 1024; // 1 GB
		const now = Math.floor(Date.now() / 1000);
		// Insert a fake attachment that consumes all but 1 byte of the quota
		await env.DB.prepare(
			`INSERT INTO attachments (id, workspace_id, r2_key, filename, content_type, size, entity_type,
       entity_id, created_by_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
			.bind(
				crypto.randomUUID(),
				workspaceId,
				"fake/r2key",
				"existing.png",
				"image/png",
				QUOTA - 1,
				"issue",
				ENTITY_ID,
				userId,
				now
			)
			.run();

		// A 2-byte upload pushes total to QUOTA + 1, exceeding the limit
		const form = new FormData();
		form.append("file", new File(["xy"], "tiny.png", { type: "image/png" }));
		form.append("entityType", "issue");
		form.append("entityId", ENTITY_ID);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(res.status).toBe(413);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("Workspace storage quota exceeded (1024 MB)");
	});

	describe("POST /api/files/links (wiki_ref and url attachment kinds)", () => {
		async function createWikiPage(headers: Record<string, string>) {
			const project = await seedProject(workspaceId, "WIKI");
			await seedGroupGrant(workspaceId, userId, project.id);
			const res = await SELF.fetch("http://localhost/api/wiki", {
				method: "POST",
				headers: { ...headers, "Content-Type": "application/json" },
				body: JSON.stringify({ title: "Linked page", content: "hello", projectId: project.id }),
			});
			const body = (await res.json()) as { id: string };
			return body.id;
		}

		it("attaches a wiki page reference and lists it with title/url", async () => {
			const headers = { ...authHeaders(token, slug), "Content-Type": "application/json" };
			const wikiPageId = await createWikiPage(headers);

			const res = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers,
				body: JSON.stringify({
					kind: "wiki_ref",
					entityType: "issue",
					entityId: ENTITY_ID,
					wikiPageId,
				}),
			});
			expect(res.status).toBe(201);

			const listRes = await SELF.fetch(
				`http://localhost/api/files?entityType=issue&entityId=${ENTITY_ID}`,
				{ headers: authHeaders(token, slug) }
			);
			const list = (await listRes.json()) as Array<{
				kind: string;
				wikiPage: { id: string; title: string; url: string } | null;
			}>;
			const entry = list.find((l) => l.kind === "wiki_ref");
			expect(entry?.wikiPage?.title).toBe("Linked page");
			expect(entry?.wikiPage?.id).toBe(wikiPageId);
		});

		it("rejects a wiki_ref for a non-existent wiki page → 404", async () => {
			const res = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers: { ...authHeaders(token, slug), "Content-Type": "application/json" },
				body: JSON.stringify({
					kind: "wiki_ref",
					entityType: "issue",
					entityId: ENTITY_ID,
					wikiPageId: crypto.randomUUID(),
				}),
			});
			expect(res.status).toBe(404);
		});

		it("attaches a URL with a label and lists it", async () => {
			const res = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers: { ...authHeaders(token, slug), "Content-Type": "application/json" },
				body: JSON.stringify({
					kind: "url",
					entityType: "issue",
					entityId: ENTITY_ID,
					url: "https://example.com/doc",
					label: "Design doc",
				}),
			});
			expect(res.status).toBe(201);

			const listRes = await SELF.fetch(
				`http://localhost/api/files?entityType=issue&entityId=${ENTITY_ID}`,
				{ headers: authHeaders(token, slug) }
			);
			const list = (await listRes.json()) as Array<{
				kind: string;
				filename: string;
				url: string | null;
			}>;
			const entry = list.find((l) => l.kind === "url");
			expect(entry?.filename).toBe("Design doc");
			expect(entry?.url).toBe("https://example.com/doc");
		});

		it("rejects a malformed URL → 400", async () => {
			const res = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers: { ...authHeaders(token, slug), "Content-Type": "application/json" },
				body: JSON.stringify({
					kind: "url",
					entityType: "issue",
					entityId: ENTITY_ID,
					url: "not-a-url",
				}),
			});
			expect(res.status).toBe(400);
		});

		it("rejects a non-http(s) URL scheme → 400", async () => {
			const res = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers: { ...authHeaders(token, slug), "Content-Type": "application/json" },
				body: JSON.stringify({
					kind: "url",
					entityType: "issue",
					entityId: ENTITY_ID,
					url: "javascript:alert(1)",
				}),
			});
			expect(res.status).toBe(400);
		});

		it("DELETE removes a link attachment without touching R2", async () => {
			const headers = { ...authHeaders(token, slug), "Content-Type": "application/json" };
			const createRes = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers,
				body: JSON.stringify({
					kind: "url",
					entityType: "issue",
					entityId: ENTITY_ID,
					url: "https://example.com",
				}),
			});
			const { id } = (await createRes.json()) as { id: string };

			const delRes = await SELF.fetch(`http://localhost/api/files/${id}`, {
				method: "DELETE",
				headers: authHeaders(token, slug),
			});
			expect(delRes.status).toBe(204);
		});

		it("rejects attaching a project-scoped wiki page the caller cannot see → 404", async () => {
			// The default fixture user is a plain member with no group grant, so a
			// freshly created project-scoped page is invisible to them (PROJ-311
			// default-deny). Bootstrap an admin in the same workspace to create it.
			const adminUser = await seedUser(`admin-${crypto.randomUUID()}@example.com`);
			await seedMember(workspaceId, adminUser.id, "admin");
			const adminToken = await seedToken(workspaceId, adminUser.id);

			const project = await seedProject(workspaceId);
			const pageRes = await SELF.fetch("http://localhost/api/wiki", {
				method: "POST",
				headers: authHeaders(adminToken, slug),
				body: JSON.stringify({
					title: "Restricted page",
					content: "secret",
					projectId: project.id,
				}),
			});
			const { id: restrictedPageId } = (await pageRes.json()) as { id: string };

			const res = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers: { ...authHeaders(token, slug), "Content-Type": "application/json" },
				body: JSON.stringify({
					kind: "wiki_ref",
					entityType: "issue",
					entityId: ENTITY_ID,
					wikiPageId: restrictedPageId,
				}),
			});
			expect(res.status).toBe(404);
		});

		it("does not leak a project-scoped wiki page's title to a caller without project access", async () => {
			const adminUser = await seedUser(`admin-${crypto.randomUUID()}@example.com`);
			await seedMember(workspaceId, adminUser.id, "admin");
			const adminToken = await seedToken(workspaceId, adminUser.id);
			const adminHeaders = { ...authHeaders(adminToken, slug), "Content-Type": "application/json" };

			const project = await seedProject(workspaceId);
			const pageRes = await SELF.fetch("http://localhost/api/wiki", {
				method: "POST",
				headers: adminHeaders,
				body: JSON.stringify({
					title: "Secret project page",
					content: "secret",
					projectId: project.id,
				}),
			});
			const { id: restrictedPageId } = (await pageRes.json()) as { id: string };

			// Admin attaches it to an entity — the attachment itself is workspace-visible,
			// only the joined wiki page details should be gated.
			const entityId = crypto.randomUUID();
			const linkRes = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers: adminHeaders,
				body: JSON.stringify({
					kind: "wiki_ref",
					entityType: "issue",
					entityId,
					wikiPageId: restrictedPageId,
				}),
			});
			expect(linkRes.status).toBe(201);

			const listRes = await SELF.fetch(
				`http://localhost/api/files?entityType=issue&entityId=${entityId}`,
				{ headers: authHeaders(token, slug) }
			);
			const list = (await listRes.json()) as Array<{ kind: string; wikiPage: unknown }>;
			const entry = list.find((l) => l.kind === "wiki_ref");
			expect(entry?.wikiPage).toBeNull();
		});

		it("trashing the linked wiki page leaves the wiki_ref attachment in place until purge (PROJ-496)", async () => {
			// Deleting a workspace-level page requires admin/owner, so create+delete
			// through a dedicated admin rather than the default member fixture.
			const adminUser = await seedUser(`admin-${crypto.randomUUID()}@example.com`);
			await seedMember(workspaceId, adminUser.id, "admin");
			const adminToken = await seedToken(workspaceId, adminUser.id);
			const adminHeaders = { ...authHeaders(adminToken, slug), "Content-Type": "application/json" };

			const project = await seedProject(workspaceId, "DOOM");
			const pageRes = await SELF.fetch("http://localhost/api/wiki", {
				method: "POST",
				headers: adminHeaders,
				body: JSON.stringify({
					title: "Doomed page",
					content: "will be deleted",
					projectId: project.id,
				}),
			});
			const { id: wikiPageId, slug: wikiPageSlug } = (await pageRes.json()) as {
				id: string;
				slug: string;
			};

			const entityId = crypto.randomUUID();
			const linkRes = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers: adminHeaders,
				body: JSON.stringify({ kind: "wiki_ref", entityType: "issue", entityId, wikiPageId }),
			});
			expect(linkRes.status).toBe(201);

			const delRes = await SELF.fetch(`http://localhost/api/wiki/${wikiPageSlug}`, {
				method: "DELETE",
				headers: adminHeaders,
			});
			expect(delRes.status).toBe(200);

			// PROJ-496: wiki attachment/wiki_ref cleanup (deleteWikiPageAttachments) moved
			// from delete time to purge time — the pointer attachment must still exist right
			// after the page is trashed.
			const listRes = await SELF.fetch(
				`http://localhost/api/files?entityType=issue&entityId=${entityId}`,
				{ headers: adminHeaders }
			);
			const list = (await listRes.json()) as Array<{ kind: string; id: string; wikiPage: unknown }>;
			const trashedEntry = list.find((l) => l.kind === "wiki_ref");
			expect(trashedEntry).toBeDefined();
			// The page still exists (not yet purged) but is trashed — it must behave like the
			// existing "unavailable ref" case (a non-visible/deleted page), not resolve full
			// title/url details for a page the user can no longer see live.
			expect(trashedEntry?.wikiPage).toBeNull();

			await resetRateLimits();
			const metadata = await mcpToolResult<{ wikiPage: unknown }>(
				workspaceId,
				"get_attachment",
				{ id: trashedEntry?.id },
				adminHeaders
			);
			expect(metadata.wikiPage).toBeNull();

			await env.DB.prepare("UPDATE wiki_pages SET deleted_at = ? WHERE id = ?")
				.bind(Math.floor(Date.now() / 1000) - 31 * 24 * 60 * 60, wikiPageId)
				.run();
			await resetRateLimits();
			const purgeRes = await SELF.fetch("http://localhost/api/wiki/purge-trash", {
				method: "POST",
				headers: adminHeaders,
			});
			expect(purgeRes.status).toBe(200);

			await resetRateLimits();
			const listAfterPurge = await SELF.fetch(
				`http://localhost/api/files?entityType=issue&entityId=${entityId}`,
				{ headers: adminHeaders }
			);
			const listAfter = (await listAfterPurge.json()) as Array<{ kind: string }>;
			expect(listAfter.find((l) => l.kind === "wiki_ref")).toBeUndefined();
		});
	});

	describe("PROJ-425: viewer role is denied write access", () => {
		it("POST /api/files rejects a viewer upload → 404", async () => {
			const { workspace, viewer } = await seedWorkspaceRoles();
			const form = new FormData();
			form.append("file", new File(["data"], "f.txt", { type: "text/plain" }));
			form.append("entityType", "issue");
			form.append("entityId", crypto.randomUUID());
			const res = await SELF.fetch("http://localhost/api/files", {
				method: "POST",
				headers: { Authorization: `Bearer ${viewer.token}`, "X-Workspace-Slug": workspace.slug },
				body: form,
			});
			expect(res.status).toBe(404);
		});

		it("POST /api/files/links rejects a viewer → 404", async () => {
			const { workspace, viewer } = await seedWorkspaceRoles();
			const res = await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers: {
					...authHeaders(viewer.token, workspace.slug),
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					kind: "url",
					entityType: "issue",
					entityId: crypto.randomUUID(),
					url: "https://example.com",
				}),
			});
			expect(res.status).toBe(404);
		});

		it("DELETE /api/files/:id rejects a viewer → 403", async () => {
			const { workspace, owner, viewer } = await seedWorkspaceRoles();
			const form = new FormData();
			form.append("file", new File(["data"], "f.txt", { type: "text/plain" }));
			form.append("entityType", "issue");
			form.append("entityId", crypto.randomUUID());
			const uploadRes = await SELF.fetch("http://localhost/api/files", {
				method: "POST",
				headers: { Authorization: `Bearer ${owner.token}`, "X-Workspace-Slug": workspace.slug },
				body: form,
			});
			const { id } = (await uploadRes.json()) as { id: string };

			const delRes = await SELF.fetch(`http://localhost/api/files/${id}`, {
				method: "DELETE",
				headers: authHeaders(viewer.token, workspace.slug),
			});
			expect(delRes.status).toBe(403);
		});
	});
});

// PROJ-234: attachments previously had no MCP surface at all. list/get/create-link/delete
// are metadata-only (no binary), so they get full MCP parity; upload/download remain
// REST-only (AGENTS.md exception).
describe("Files MCP tools", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;

	beforeEach(async () => {
		const fixture = await seedFixture();
		token = fixture.token;
		slug = fixture.workspace.slug;
		workspaceId = fixture.workspace.id;
	});

	it("create_link_attachment + list_attachments + get_attachment + delete_attachment round-trip", async () => {
		const headers = authHeaders(token, slug);
		const entityId = crypto.randomUUID();

		const created = await mcpToolResult<{ id: string; kind: string }>(
			workspaceId,
			"create_link_attachment",
			{ kind: "url", entityType: "issue", entityId, url: "https://example.com", label: "Docs" },
			headers
		);
		expect(created.kind).toBe("url");

		const list = await mcpToolResult<Array<{ id: string; filename: string; url: string | null }>>(
			workspaceId,
			"list_attachments",
			{ entityType: "issue", entityId },
			headers
		);
		expect(list).toHaveLength(1);
		expect(list[0].id).toBe(created.id);
		expect(list[0].url).toBe("https://example.com");

		const meta = await mcpToolResult<{ id: string; filename: string }>(
			workspaceId,
			"get_attachment",
			{ id: created.id },
			headers
		);
		expect(meta.filename).toBe("Docs");

		await mcpToolResult<{ ok: true }>(
			workspaceId,
			"delete_attachment",
			{ id: created.id },
			headers
		);

		const afterDelete = await mcpToolResult<unknown[]>(
			workspaceId,
			"list_attachments",
			{ entityType: "issue", entityId },
			headers
		);
		expect(afterDelete).toHaveLength(0);
	});

	it("get_attachment returns a not_found tool error for an unknown id", async () => {
		const res = await mcpCall(
			workspaceId,
			"tools/call",
			{ name: "get_attachment", arguments: { id: crypto.randomUUID() } },
			authHeaders(token, slug)
		);
		expect("error" in (res as object)).toBe(false);
		expect(toolError(res)?.code).toBe("not_found");
	});

	it("create_link_attachment rejects a wiki_ref for a non-existent page", async () => {
		const res = await mcpCall(
			workspaceId,
			"tools/call",
			{
				name: "create_link_attachment",
				arguments: {
					kind: "wiki_ref",
					entityType: "issue",
					entityId: crypto.randomUUID(),
					wikiPageId: crypto.randomUUID(),
				},
			},
			authHeaders(token, slug)
		);
		expect("error" in (res as object)).toBe(false);
		expect(toolError(res)?.code).toBe("not_found");
	});

	it("delete_attachment via MCP also removes the underlying R2 object for uploaded files", async () => {
		const form = new FormData();
		form.append("file", new File(["mcp delete test"], "mcp.txt", { type: "text/plain" }));
		form.append("entityType", "issue");
		form.append("entityId", crypto.randomUUID());
		const uploadRes = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "X-Workspace-Slug": slug },
			body: form,
		});
		const { id } = (await uploadRes.json()) as { id: string };

		const row = await env.DB.prepare("SELECT r2_key FROM attachments WHERE id = ?")
			.bind(id)
			.first<{ r2_key: string }>();
		expect(await env.R2.get(row?.r2_key ?? "")).not.toBeNull();

		await mcpToolResult<{ ok: true }>(
			workspaceId,
			"delete_attachment",
			{ id },
			authHeaders(token, slug)
		);

		expect(await env.R2.get(row?.r2_key ?? "")).toBeNull();
	});

	it("list_attachments scopes by workspace — another workspace sees no rows for the same entityId", async () => {
		const other = await seedFixture();
		const result = await mcpToolResult<unknown[]>(
			other.workspace.id,
			"list_attachments",
			{ entityType: "issue", entityId: ENTITY_ID },
			authHeaders(other.token, other.workspace.slug)
		);
		expect(result).toEqual([]);
	});

	it("create_link_attachment via MCP rejects a viewer session with a not_found tool error", async () => {
		const { workspace, viewer } = await seedWorkspaceRoles();
		const res = await mcpCall(
			workspace.id,
			"tools/call",
			{
				name: "create_link_attachment",
				arguments: {
					kind: "url",
					entityType: "issue",
					entityId: crypto.randomUUID(),
					url: "https://example.com",
				},
			},
			authHeaders(viewer.token, workspace.slug)
		);
		expect("error" in (res as object)).toBe(false);
		expect(toolError(res)?.code).toBe("not_found");
	});

	it("delete_attachment via MCP rejects a viewer session with a forbidden tool error", async () => {
		const { workspace, owner, viewer } = await seedWorkspaceRoles();
		const created = await mcpToolResult<{ id: string }>(
			workspace.id,
			"create_link_attachment",
			{
				kind: "url",
				entityType: "issue",
				entityId: crypto.randomUUID(),
				url: "https://example.com",
			},
			authHeaders(owner.token, workspace.slug)
		);

		const res = await mcpCall(
			workspace.id,
			"tools/call",
			{ name: "delete_attachment", arguments: { id: created.id } },
			authHeaders(viewer.token, workspace.slug)
		);
		expect("error" in (res as object)).toBe(false);
		expect(toolError(res)?.code).toBe("forbidden");
	});
});

// PROJ-639: an attachment hangs off an issue or a wiki page, and those live in projects
// that are default-deny. Nothing resolved that chain, so workspace membership alone got
// you the filename, size and bytes of every attachment in the workspace.
describe("Attachment project visibility", () => {
	let slug: string;
	let workspaceId: string;
	let memberToken: string;
	let memberId: string;
	let adminToken: string;
	// A project the member holds no grant on, with an issue and an attachment on it.
	let hiddenIssueId: string;
	let hiddenAttachmentId: string;
	let hiddenR2Key: string;
	// A project the member can write.
	let grantedProjectId: string;

	async function seedAttachment(entityType: string, entityId: string, filename: string) {
		const id = crypto.randomUUID();
		const r2Key = `${workspaceId}/${crypto.randomUUID()}`;
		await env.R2.put(r2Key, "secret bytes");
		await env.DB.prepare(
			`INSERT INTO attachments (id, workspace_id, kind, r2_key, filename, content_type, size,
	       entity_type, entity_id, created_by_id, created_at)
	     VALUES (?, ?, 'file', ?, ?, 'text/plain', 12, ?, ?, ?, ?)`
		)
			.bind(
				id,
				workspaceId,
				r2Key,
				filename,
				entityType,
				entityId,
				memberId,
				Math.floor(Date.now() / 1000)
			)
			.run();
		return { id, r2Key };
	}

	beforeEach(async () => {
		const fixture = await seedFixture();
		slug = fixture.workspace.slug;
		workspaceId = fixture.workspace.id;
		memberToken = fixture.token;
		memberId = fixture.user.id;

		const admin = await seedUser(`admin-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, admin.id, "admin");
		adminToken = await seedToken(workspaceId, admin.id);

		const granted = await seedProject(workspaceId, "OPEN");
		grantedProjectId = granted.id;
		await seedGroupGrant(workspaceId, memberId, granted.id, "member");

		const hidden = await seedProject(workspaceId, "SECRET");
		const issue = await seedIssue(workspaceId, hidden.id, admin.id, { title: "Hidden issue" });
		hiddenIssueId = issue.id;
		const att = await seedAttachment("issue", issue.id, "confidential.txt");
		hiddenAttachmentId = att.id;
		hiddenR2Key = att.r2Key;
	});

	const asMember = () => authHeaders(memberToken, slug);

	it("hides attachments on an issue in a project the member has no grant on", async () => {
		const res = await SELF.fetch(
			`http://localhost/api/files?entityType=issue&entityId=${hiddenIssueId}`,
			{ headers: asMember() }
		);
		expect(res.status).toBe(200);
		// The filename alone is the leak this closes — "acquisition-terms.pdf" on a ticket
		// you cannot see tells you plenty without the bytes.
		expect(await res.json()).toEqual([]);
	});

	it("404s the metadata read for an attachment on an invisible issue", async () => {
		const res = await SELF.fetch(`http://localhost/api/files/${hiddenAttachmentId}/metadata`, {
			headers: asMember(),
		});
		expect(res.status).toBe(404);
	});

	it("404s the download rather than streaming the bytes", async () => {
		const res = await SELF.fetch(`http://localhost/api/files/${hiddenAttachmentId}`, {
			headers: asMember(),
		});
		expect(res.status).toBe(404);
		// Assert on the body too: the route 404s separately when the R2 object is missing,
		// so a status check alone would pass even if authz were bypassed and the object
		// simply absent. This proves the row was never handed over.
		expect(await res.text()).not.toContain("secret bytes");
	});

	it("404s the delete and leaves the R2 object intact", async () => {
		const res = await SELF.fetch(`http://localhost/api/files/${hiddenAttachmentId}`, {
			method: "DELETE",
			headers: asMember(),
		});
		expect(res.status).toBe(404);
		expect(await env.R2.get(hiddenR2Key)).not.toBeNull();
		const row = await env.DB.prepare("SELECT id FROM attachments WHERE id = ?")
			.bind(hiddenAttachmentId)
			.first();
		expect(row).not.toBeNull();
	});

	it("hides attachments on, and links to, a page with no project from a member but not an admin (PROJ-309)", async () => {
		const now = Math.floor(Date.now() / 1000);
		const pageId = crypto.randomUUID();
		await env.DB.prepare(
			`INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content,
	       parent_id, created_by_id, updated_by_id, created_at, updated_at)
	     VALUES (?, ?, NULL, ?, 'Stray', '', NULL, ?, ?, ?, ?)`
		)
			.bind(pageId, workspaceId, `stray-${pageId.slice(0, 8)}`, memberId, memberId, now, now)
			.run();
		await seedAttachment("wiki_page", pageId, "stray.txt");
		const issue = await seedIssue(workspaceId, grantedProjectId, memberId, { title: "Open issue" });
		const ref = await SELF.fetch("http://localhost/api/files/links", {
			method: "POST",
			headers: authHeaders(adminToken, slug),
			body: JSON.stringify({
				kind: "wiki_ref",
				entityType: "issue",
				entityId: issue.id,
				wikiPageId: pageId,
			}),
		});
		expect(ref.status).toBe(201);

		const list = async (headers: Record<string, string>, type: string, id: string) =>
			(await (
				await SELF.fetch(`http://localhost/api/files?entityType=${type}&entityId=${id}`, {
					headers,
				})
			).json()) as Array<{ kind: string; wikiPage: { id: string } | null }>;
		const asAdmin = authHeaders(adminToken, slug);

		expect(await list(asMember(), "wiki_page", pageId)).toEqual([]);
		expect(await list(asAdmin, "wiki_page", pageId)).toHaveLength(1);
		const memberRef = (await list(asMember(), "issue", issue.id)).find(
			(a) => a.kind === "wiki_ref"
		);
		const adminRef = (await list(asAdmin, "issue", issue.id)).find((a) => a.kind === "wiki_ref");
		expect(memberRef).toBeDefined();
		expect(memberRef?.wikiPage).toBeNull();
		expect(adminRef?.wikiPage?.id).toBe(pageId);
	});

	it("hides attachments on a wiki page in an invisible project", async () => {
		const now = Math.floor(Date.now() / 1000);
		const hiddenProject = await env.DB.prepare(
			"SELECT id FROM projects WHERE workspace_id = ? AND key = 'SECRET'"
		)
			.bind(workspaceId)
			.first<{ id: string }>();

		const pages: Record<string, string> = {
			scoped: crypto.randomUUID(),
			granted: crypto.randomUUID(),
		};
		for (const [name, id] of Object.entries(pages)) {
			await env.DB.prepare(
				`INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content,
		       parent_id, created_by_id, updated_by_id, created_at, updated_at)
		     VALUES (?, ?, ?, ?, ?, '', NULL, ?, ?, ?, ?)`
			)
				.bind(
					id,
					workspaceId,
					name === "scoped" ? hiddenProject?.id : grantedProjectId,
					`page-${name}-${id.slice(0, 8)}`,
					name,
					memberId,
					memberId,
					now,
					now
				)
				.run();
			await seedAttachment("wiki_page", id, `${name}.txt`);
		}

		const scoped = await SELF.fetch(
			`http://localhost/api/files?entityType=wiki_page&entityId=${pages.scoped}`,
			{ headers: asMember() }
		);
		expect(await scoped.json()).toEqual([]);

		const granted = await SELF.fetch(
			`http://localhost/api/files?entityType=wiki_page&entityId=${pages.granted}`,
			{ headers: asMember() }
		);
		expect(((await granted.json()) as unknown[]).length).toBe(1);
	});

	it("still shows the attachment to a workspace admin", async () => {
		// The filter must be scoped to grant-less members; an admin losing access would be
		// this fix overshooting into a denial of service.
		const list = await SELF.fetch(
			`http://localhost/api/files?entityType=issue&entityId=${hiddenIssueId}`,
			{ headers: authHeaders(adminToken, slug) }
		);
		expect(((await list.json()) as unknown[]).length).toBe(1);

		const meta = await SELF.fetch(`http://localhost/api/files/${hiddenAttachmentId}/metadata`, {
			headers: authHeaders(adminToken, slug),
		});
		expect(meta.status).toBe(200);
	});

	it("still lists an attachment whose entity_id resolves to nothing", async () => {
		// entity_id is not a foreign key, so free-floating attachments are legal and have no
		// project to authorise against. Requiring a *visible* owner rather than the absence
		// of an invisible one would make these vanish from their own uploader's view.
		const orphanId = crypto.randomUUID();
		await seedAttachment("issue", orphanId, "orphan.txt");

		const res = await SELF.fetch(
			`http://localhost/api/files?entityType=issue&entityId=${orphanId}`,
			{ headers: asMember() }
		);
		expect(((await res.json()) as Array<{ filename: string }>).map((a) => a.filename)).toEqual([
			"orphan.txt",
		]);
	});

	it("rejects uploading onto an issue in an invisible project without orphaning the R2 object", async () => {
		const before = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM attachments WHERE workspace_id = ?"
		)
			.bind(workspaceId)
			.first<{ n: number }>();

		const form = new FormData();
		form.append("file", new File(["planted"], "planted.txt", { type: "text/plain" }));
		form.append("entityType", "issue");
		form.append("entityId", hiddenIssueId);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${memberToken}`, "X-Workspace-Slug": slug },
			body: form,
		});
		// 404, not 403: an invisible project 404s so its existence never leaks (see
		// requireProjectAccess).
		expect(res.status).toBe(404);

		const after = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM attachments WHERE workspace_id = ?"
		)
			.bind(workspaceId)
			.first<{ n: number }>();
		expect(after?.n).toBe(before?.n);

		// The route puts bytes in R2 before recordUpload can reject, so it must clean up or
		// every rejected upload leaves a billable orphan.
		const keys = await env.R2.list({ prefix: `${workspaceId}/` });
		expect(keys.objects.map((o) => o.key)).toEqual([hiddenR2Key]);
	});

	it("rejects a link attachment onto an issue in an invisible project", async () => {
		const res = await SELF.fetch("http://localhost/api/files/links", {
			method: "POST",
			headers: asMember(),
			body: JSON.stringify({
				kind: "url",
				entityType: "issue",
				entityId: hiddenIssueId,
				url: "https://example.com",
			}),
		});
		expect(res.status).toBe(404);
	});

	it("lets only an admin attach a link to a page with no project (PROJ-309)", async () => {
		const pageId = crypto.randomUUID();
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			`INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content,
	       parent_id, created_by_id, updated_by_id, created_at, updated_at)
	     VALUES (?, ?, NULL, ?, 'Stray', '', NULL, ?, ?, ?, ?)`
		)
			.bind(pageId, workspaceId, `stray-${pageId.slice(0, 8)}`, memberId, memberId, now, now)
			.run();
		const attach = (headers: Record<string, string>) =>
			SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers,
				body: JSON.stringify({
					kind: "url",
					entityType: "wiki_page",
					entityId: pageId,
					url: "https://example.com",
				}),
			});

		expect((await attach(asMember())).status).toBe(404);
		expect((await attach(authHeaders(adminToken, slug))).status).toBe(201);
	});

	it("rejects an upload onto a project where the member's grant is viewer-only", async () => {
		const viewerUser = await seedUser(`viewer-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, viewerUser.id, "member");
		await seedGroupGrant(workspaceId, viewerUser.id, grantedProjectId, "viewer");
		const viewerToken = await seedToken(workspaceId, viewerUser.id);
		const issue = await seedIssue(workspaceId, grantedProjectId, memberId, { title: "Open issue" });

		const form = new FormData();
		form.append("file", new File(["nope"], "nope.txt", { type: "text/plain" }));
		form.append("entityType", "issue");
		form.append("entityId", issue.id);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${viewerToken}`, "X-Workspace-Slug": slug },
			body: form,
		});
		// 403, not 404: the project is visible to them, the write is what's refused. Their
		// workspace role is `member`, so the flat requireAttachmentWrite guard passes and only
		// the per-project grant can reject this.
		expect(res.status).toBe(403);
	});

	it("still allows an upload onto an issue in a project the member can write", async () => {
		const issue = await seedIssue(workspaceId, grantedProjectId, memberId, { title: "Open issue" });
		const form = new FormData();
		form.append("file", new File(["fine"], "fine.txt", { type: "text/plain" }));
		form.append("entityType", "issue");
		form.append("entityId", issue.id);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${memberToken}`, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(res.status).toBe(201);
	});

	it("hides the attachment from the MCP surface too", async () => {
		const res = await mcpCall(
			workspaceId,
			"tools/call",
			{ name: "get_attachment", arguments: { id: hiddenAttachmentId } },
			asMember()
		);
		expect("error" in (res as object)).toBe(false);
		expect(toolError(res)?.code).toBe("not_found");
	});
});

describe("PROJ-1227: deleting an attachment needs write access to its project", () => {
	async function setup(grant: string, owner: "issue" | "wiki_page" | "none") {
		const fixture = await seedFixture();
		const { id: workspaceId, slug } = fixture.workspace;
		const project = await seedProject(workspaceId);
		await seedGroupGrant(workspaceId, fixture.user.id, project.id, grant);
		const now = Math.floor(Date.now() / 1000);

		let entityId: string = crypto.randomUUID();
		if (owner === "issue") {
			entityId = (await seedIssue(workspaceId, project.id, fixture.user.id)).id;
		} else if (owner === "wiki_page") {
			await env.DB.prepare(
				"INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content, created_by_id, updated_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'Page', '', ?, ?, ?, ?)"
			)
				.bind(
					entityId,
					workspaceId,
					project.id,
					entityId,
					fixture.user.id,
					fixture.user.id,
					now,
					now
				)
				.run();
		}

		const id = crypto.randomUUID();
		const r2Key = `${workspaceId}/${id}`;
		await env.R2.put(r2Key, "bytes");
		await env.DB.prepare(
			"INSERT INTO attachments (id, workspace_id, kind, r2_key, filename, content_type, size, entity_type, entity_id, created_by_id, created_at) VALUES (?, ?, 'file', ?, 'a.txt', 'text/plain', 5, ?, ?, ?, ?)"
		)
			.bind(
				id,
				workspaceId,
				r2Key,
				owner === "wiki_page" ? "wiki_page" : "issue",
				entityId,
				fixture.user.id,
				now
			)
			.run();

		return { id, r2Key, workspaceId, headers: authHeaders(fixture.token, slug) };
	}

	/** "ok" or "forbidden", whichever surface was used. */
	async function remove(surface: "REST" | "MCP", s: Awaited<ReturnType<typeof setup>>) {
		if (surface === "REST") {
			const res = await SELF.fetch(`http://localhost/api/files/${s.id}`, {
				method: "DELETE",
				headers: s.headers,
			});
			if (res.status === 403) return "forbidden";
			return res.ok ? "ok" : String(res.status);
		}
		const res = await mcpCall(
			s.workspaceId,
			"tools/call",
			{ name: "delete_attachment", arguments: { id: s.id } },
			s.headers
		);
		return toolError(res)?.code ?? ("error" in res ? "protocol error" : "ok");
	}

	const exists = async (id: string) =>
		(await env.DB.prepare("SELECT 1 FROM attachments WHERE id = ?").bind(id).first()) !== null;

	const cases = (["REST", "MCP"] as const).flatMap((surface) =>
		(["issue", "wiki_page"] as const).map((owner) => [surface, owner] as const)
	);

	it.each(cases)("%s: a viewer grant cannot delete from a %s", async (surface, owner) => {
		const s = await setup("viewer", owner);
		expect(await remove(surface, s)).toBe("forbidden");
		expect(await exists(s.id)).toBe(true);
		const object = await env.R2.get(s.r2Key);
		expect(await object?.text()).toBe("bytes");
	});

	it.each(cases)("%s: a member grant can delete from a %s", async (surface, owner) => {
		const s = await setup("member", owner);
		expect(await remove(surface, s)).toBe("ok");
		expect(await exists(s.id)).toBe(false);
		expect(await env.R2.head(s.r2Key)).toBeNull();
	});

	it.each(["REST", "MCP"] as const)(
		"%s: an attachment with no owning row stays workspace-scoped",
		async (surface) => {
			const s = await setup("viewer", "none");
			expect(await remove(surface, s)).toBe("ok");
		}
	);
});

// PROJ-1229: the project grant decides, not the workspace role.
describe("PROJ-1229: a workspace viewer attaches files where the project grant allows", () => {
	async function setup(grant: "member" | "viewer" | "none") {
		const fixture = await seedFixture({ role: "viewer" });
		const { id: workspaceId, slug } = fixture.workspace;
		const project = await seedProject(workspaceId);
		if (grant !== "none") {
			await seedGroupGrant(workspaceId, fixture.user.id, project.id, grant);
		}
		const issueId = (await seedIssue(workspaceId, project.id, fixture.user.id)).id;
		const headers = authHeaders(fixture.token, slug);
		return { workspaceId, slug, token: fixture.token, userId: fixture.user.id, issueId, headers };
	}
	type Setup = Awaited<ReturnType<typeof setup>>;

	async function seedUrlAttachment(s: Setup, entityId: string) {
		const id = crypto.randomUUID();
		await env.DB.prepare(
			"INSERT INTO attachments (id, workspace_id, kind, r2_key, filename, content_type, size, url, entity_type, entity_id, created_by_id, created_at) VALUES (?, ?, 'url', '', '', '', 0, 'https://example.com', 'issue', ?, ?, 0)"
		)
			.bind(id, s.workspaceId, entityId, s.userId)
			.run();
		return id;
	}

	const count = async (s: Setup) =>
		(
			await env.DB.prepare("SELECT COUNT(*) AS n FROM attachments WHERE workspace_id = ?")
				.bind(s.workspaceId)
				.first<{ n: number }>()
		)?.n;

	/** "ok", "forbidden" or "not_found", whichever surface was used. */
	async function call(
		surface: "REST" | "MCP",
		op: "link" | "delete",
		s: Setup,
		entityId: string,
		attachmentId = ""
	) {
		const link = { kind: "url", entityType: "issue", entityId, url: "https://example.com" };
		if (surface === "REST") {
			const res =
				op === "link"
					? await SELF.fetch("http://localhost/api/files/links", {
							method: "POST",
							headers: s.headers,
							body: JSON.stringify(link),
						})
					: await SELF.fetch(`http://localhost/api/files/${attachmentId}`, {
							method: "DELETE",
							headers: s.headers,
						});
			if (res.status === 403) return "forbidden";
			if (res.status === 404) return "not_found";
			return res.ok ? "ok" : String(res.status);
		}
		const res = await mcpCall(
			s.workspaceId,
			"tools/call",
			op === "link"
				? { name: "create_link_attachment", arguments: link }
				: { name: "delete_attachment", arguments: { id: attachmentId } },
			s.headers
		);
		return toolError(res)?.code ?? ("error" in res ? "protocol error" : "ok");
	}

	async function upload(s: Setup, entityId: string) {
		const form = new FormData();
		form.append("file", new File(["hi"], "a.txt", { type: "text/plain" }));
		form.append("entityType", "issue");
		form.append("entityId", entityId);
		const res = await SELF.fetch("http://localhost/api/files", {
			method: "POST",
			headers: { Authorization: `Bearer ${s.token}`, "X-Workspace-Slug": s.slug },
			body: form,
		});
		return res.status;
	}

	it.each(["REST", "MCP"] as const)("%s: a member grant can link and delete", async (surface) => {
		const s = await setup("member");
		expect(await call(surface, "link", s, s.issueId)).toBe("ok");
		const id = await seedUrlAttachment(s, s.issueId);
		expect(await call(surface, "delete", s, s.issueId, id)).toBe("ok");
		expect(await count(s)).toBe(1);
	});

	it("a member grant can upload over REST", async () => {
		const s = await setup("member");
		expect(await upload(s, s.issueId)).toBe(201);
		expect(await count(s)).toBe(1);
	});

	const refused = [
		["viewer", "forbidden", 403],
		["none", "not_found", 404],
	] as const;

	it.each(
		(["REST", "MCP"] as const).flatMap((surface) =>
			refused.map(([grant, code]) => [surface, grant, code] as const)
		)
	)("%s: a %s grant can neither link nor delete", async (surface, grant, code) => {
		const s = await setup(grant);
		const id = await seedUrlAttachment(s, s.issueId);
		expect(await call(surface, "link", s, s.issueId)).toBe(code);
		expect(await call(surface, "delete", s, s.issueId, id)).toBe(code);
		expect(await count(s)).toBe(1);
	});

	it.each(refused)("a %s grant cannot upload over REST", async (grant, _code, status) => {
		const s = await setup(grant);
		expect(await upload(s, s.issueId)).toBe(status);
		expect(await count(s)).toBe(0);
	});

	it.each(["REST", "MCP"] as const)(
		"%s: an attachment with no owning row stays refused",
		async (surface) => {
			const s = await setup("member");
			const orphan = crypto.randomUUID();
			const id = await seedUrlAttachment(s, orphan);
			expect(await call(surface, "link", s, orphan)).toBe("not_found");
			expect(await call(surface, "delete", s, orphan, id)).toBe("forbidden");
			expect(await count(s)).toBe(1);
		}
	);
});

describe("PROJ-1233: a hidden entity answers like an unknown one", () => {
	beforeEach(resetRateLimits);

	async function setup(role: "viewer" | "member") {
		const fixture = await seedFixture({ role });
		const { id: workspaceId, slug } = fixture.workspace;
		const admin = await seedUser(`admin-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, admin.id, "admin");
		const project = await seedProject(workspaceId, "SECRET");
		const issue = await seedIssue(workspaceId, project.id, admin.id);
		const page = async (projectId: string | null) => {
			const id = crypto.randomUUID();
			await env.DB.prepare(
				"INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content, created_by_id, updated_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'Page', '', ?, ?, 0, 0)"
			)
				.bind(id, workspaceId, projectId, id, admin.id, admin.id)
				.run();
			return id;
		};
		return {
			workspaceId,
			slug,
			token: fixture.token,
			userId: fixture.user.id,
			projectId: project.id,
			headers: authHeaders(fixture.token, slug),
			issueId: issue.id,
			hidden: [
				["issue", issue.id],
				["wiki_page", await page(project.id)],
				["wiki_page", await page(null)],
			] as const,
		};
	}
	type Setup = Awaited<ReturnType<typeof setup>>;
	const unknown = () =>
		[
			["issue", crypto.randomUUID()],
			["wiki_page", crypto.randomUUID()],
		] as const;

	const linkArgs = (entityType: string, entityId: string) => ({
		kind: "url",
		entityType,
		entityId,
		url: "https://example.com",
	});

	async function answer(res: Response) {
		return { status: res.status, body: await res.json() };
	}
	const restLink = async (s: Setup, type: string, id: string) =>
		answer(
			await SELF.fetch("http://localhost/api/files/links", {
				method: "POST",
				headers: s.headers,
				body: JSON.stringify(linkArgs(type, id)),
			})
		);
	const mcpLink = async (s: Setup, type: string, id: string) =>
		toolError(
			await mcpCall(
				s.workspaceId,
				"tools/call",
				{ name: "create_link_attachment", arguments: linkArgs(type, id) },
				s.headers
			)
		);
	const upload = async (s: Setup, type: string, id: string) => {
		const form = new FormData();
		form.append("file", new File(["hi"], "a.txt", { type: "text/plain" }));
		form.append("entityType", type);
		form.append("entityId", id);
		return answer(
			await SELF.fetch("http://localhost/api/files", {
				method: "POST",
				headers: { Authorization: `Bearer ${s.token}`, "X-Workspace-Slug": s.slug },
				body: form,
			})
		);
	};

	it.each([
		["REST link", restLink],
		["MCP link", mcpLink],
		["upload", upload],
	] as const)("%s: a viewer gets one answer for all of them", async (_name, write) => {
		const s = await setup("viewer");
		const targets = [...s.hidden, ...unknown()];
		const answers = [];
		for (const [type, id] of targets) answers.push(await write(s, type, id));
		expect(answers[0]).toBeDefined();
		expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
		expect(JSON.stringify(answers[0])).toMatch(/Not found/);
	});

	it.each(["viewer", "member"] as const)(
		"a %s gets one answer for a hidden and an unknown ref",
		async (role) => {
			const s = await setup(role);
			const hidden = await restLink(s, "issue", "SECRET-1");
			expect(hidden.status).toBe(404);
			expect(await restLink(s, "issue", "SECRET-999")).toEqual(hidden);
		}
	);

	it("a member gets 404 for a hidden one", async () => {
		const s = await setup("member");
		for (const [type, id] of s.hidden) {
			expect(await restLink(s, type, id)).toEqual({ status: 404, body: { error: "Not found" } });
		}
	});

	it("a member still attaches to an id with no row", async () => {
		const s = await setup("member");
		for (const [type, id] of unknown()) {
			expect((await restLink(s, type, id)).status).toBe(201);
			expect((await upload(s, type, id)).status).toBe(201);
		}
	});

	describe("upload checks access before storing", () => {
		async function puts(run: () => Promise<{ status: number }>) {
			const put = vi.spyOn(env.R2, "put");
			try {
				const { status } = await run();
				return { status, puts: put.mock.calls.length };
			} finally {
				put.mockRestore();
			}
		}

		it.each([
			["a hidden issue", "member", "hidden", 404],
			["an unknown issue", "viewer", "unknown", 404],
			["a ref to no issue", "member", "ref", 404],
			["an issue the caller can only read", "member", "read-only", 403],
		] as const)("never calls R2.put for %s", async (_name, role, target, status) => {
			const s = await setup(role);
			if (target === "read-only") {
				await seedGroupGrant(s.workspaceId, s.userId, s.projectId, "viewer");
			}
			const id =
				target === "unknown" ? crypto.randomUUID() : target === "ref" ? "SECRET-999" : s.issueId;
			expect(await puts(() => upload(s, "issue", id))).toEqual({ status, puts: 0 });
		});

		it("calls it once for an allowed upload", async () => {
			const s = await setup("member");
			await seedGroupGrant(s.workspaceId, s.userId, s.projectId, "member");
			expect(await puts(() => upload(s, "issue", s.issueId))).toEqual({ status: 201, puts: 1 });
		});
	});
});
