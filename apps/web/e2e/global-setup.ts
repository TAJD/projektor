/**
 * Playwright global setup — runs once before all test workers.
 *
 * Creates an isolated test workspace on the target dev deployment so tests
 * never read from or write to the production/default workspace.
 *
 * Authentication relies on the server-side dev bypass: when the deployment is
 * configured with ENVIRONMENT=development and DEV_USER_EMAIL, every API
 * request is automatically authenticated as that user — no credentials needed
 * in setup.  This is intentional: the suite is designed for dev deployments
 * only (see README.md).
 *
 * Writes a JSON context file (`e2e/.e2e-ctx.json`) read by the specs.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface E2EContext {
	workspaceSlug: string;
	testIssueId: string;
	grantedProjectId: string;
	grantedProjectKey: string;
}

// Resolved at runtime relative to the playwright config file's cwd (apps/web/).
export const CTX_FILE = path.resolve(process.cwd(), "e2e", ".e2e-ctx.json");

async function post(url: string, body: unknown): Promise<unknown> {
	const res = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	if (!res.ok) {
		const text = await res.text();
		throw new Error(`POST ${url} → ${res.status}: ${text}`);
	}
	return res.json();
}

async function wsPost(url: string, slug: string, body: unknown): Promise<unknown> {
	const res = await fetch(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"X-Workspace-Slug": slug,
		},
		body: JSON.stringify(body),
	});
	if (!res.ok) {
		const text = await res.text();
		throw new Error(`POST ${url} (ws=${slug}) → ${res.status}: ${text}`);
	}
	return res.json();
}

async function wsGet(url: string, slug: string): Promise<unknown> {
	const res = await fetch(url, { headers: { "X-Workspace-Slug": slug } });
	if (!res.ok) {
		const text = await res.text();
		throw new Error(`GET ${url} (ws=${slug}) → ${res.status}: ${text}`);
	}
	return res.json();
}

export default async function globalSetup(): Promise<void> {
	const base = process.env.E2E_BASE_URL;
	if (!base) {
		throw new Error(
			"E2E_BASE_URL is required.\n" +
				"Point it at a dev deployment (ENVIRONMENT=development, DEV_USER_EMAIL set).\n" +
				"Example: E2E_BASE_URL=https://dev.your-instance.workers.dev pnpm --filter @projektor/web exec playwright test"
		);
	}

	// Use a timestamp slug so each CI run gets its own isolated workspace.
	const slug = `e2e-${Date.now()}`;
	console.log(`[e2e setup] Creating isolated workspace: ${slug}`);

	// Only someone already in a workspace can create one, so give serve.sh's empty database
	// its first. A deployed dev instance doesn't share this secret and answers 403.
	const seeded = await fetch(`${base}/bootstrap`, { headers: { "X-Bootstrap-Secret": "e2e" } });
	if (!seeded.ok && seeded.status !== 403) {
		throw new Error(`GET ${base}/bootstrap → ${seeded.status}: ${await seeded.text()}`);
	}

	// 1. Create workspace (auth: dev bypass on the server)
	await post(`${base}/api/workspaces`, { name: "E2E Test Workspace", slug });

	// The dev user is shared across specs. A fresh database may still need
	// the optional display-name step before tests can interact with the page.
	const me = (await wsGet(`${base}/auth/me`, slug)) as { needsDisplayName?: boolean };
	if (me.needsDisplayName) {
		const res = await fetch(`${base}/auth/me`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", "X-Workspace-Slug": slug },
			body: JSON.stringify({ skip: true }),
		});
		if (!res.ok) throw new Error(`Could not skip the display-name prompt (HTTP ${res.status})`);
	}

	// 2. Workspace creation auto-seeds default task statuses, so read "todo" back.
	const seededStatuses = (await wsGet(`${base}/api/task-statuses`, slug)) as Array<{
		id: string;
		key: string;
	}>;
	const todoStatus = seededStatuses.find((s) => s.key === "todo");
	if (!todoStatus) {
		throw new Error(
			`Expected a default 'todo' task status to be seeded for workspace ${slug}, ` +
				`got keys: ${seededStatuses.map((s) => s.key).join(", ")}`
		);
	}

	// 3. Create a project (issues require a projectId)
	const project = (await wsPost(`${base}/api/projects`, slug, {
		name: "E2E Project",
		key: "E2E",
	})) as { id: string; key: string };

	// 4. Create the issue the editor-freeze test edits
	const testIssue = (await wsPost(`${base}/api/issues`, slug, {
		projectId: project.id,
		title: "E2E editor test issue",
		statusId: todoStatus.id,
		priority: "medium",
	})) as { id: string };

	// 5. Create a second issue so the board has meaningful content
	await wsPost(`${base}/api/issues`, slug, {
		projectId: project.id,
		title: "E2E background issue",
		statusId: todoStatus.id,
		priority: "low",
	});

	const ctx: E2EContext = {
		workspaceSlug: slug,
		testIssueId: testIssue.id,
		grantedProjectId: project.id,
		grantedProjectKey: project.key,
	};

	fs.writeFileSync(CTX_FILE, JSON.stringify(ctx, null, 2));
	console.log(`[e2e setup] Context written to ${CTX_FILE}`);
}
