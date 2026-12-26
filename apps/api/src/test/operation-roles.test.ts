// PROJ-1208: every non-read operation declares a role. A workspace viewer with no
// project grant is refused, except for operations that return only per-item or no-op
// results listed in VIEWER_ACCEPTED / VIEWER_ITEMIZED.

import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ALL_OPERATIONS } from "../openapi";
import { defineOperation, toMcpTool } from "../operations/define";
import { coreMCPTools } from "../routes/mcp";
import { requestWorkspaceAccess } from "../services/access-requests";
import { ForbiddenError, NotFoundError } from "../services/errors";
import type { ServiceCtx } from "../services/types";
import { seedIssue, seedMember, seedProject, seedUser, seedWorkspace } from "./helpers";

const WORKSPACE_LESS = [
	"create_workspace",
	"get_my_access_request",
	"get_playbook",
	"get_workflow",
	"list_playbooks",
	"list_workspaces",
	"request_workspace_access",
];

const VIEWER_ACCEPTED: Record<string, string> = {
	mark_wiki_notifications_read: "personal: touches only the caller's own notifications",
	release_files: "answers {released: []}: claims in projects the caller can't see are not found",
};

const VIEWER_ITEMIZED: Record<string, string> = {
	create_issue_links:
		"returns only per-link not_found/forbidden errors and writes no rows when no project is writable",
};

const toolFor = (id: string) => {
	const op = ALL_OPERATIONS.find((o) => o.id === id);
	if (!op) throw new Error(`no operation ${id}`);
	return toMcpTool(op);
};

async function fixture() {
	const workspace = await seedWorkspace();
	const person = async (role: string): Promise<ServiceCtx> => {
		const user = await seedUser(`${crypto.randomUUID()}@example.com`);
		await seedMember(workspace.id, user.id, role);
		return {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId: workspace.id,
			workspaceSlug: workspace.slug,
			workspaceName: "Test Workspace",
			userId: user.id,
			role: role as ServiceCtx["role"],
			authKind: "human",
		};
	};
	const owner = await person("owner");
	const viewer = await person("viewer");

	const as = async (id: string, args: object) =>
		(await toolFor(id).handler(args, owner)) as { id: string };

	let projectId: Promise<string> | undefined;
	const project = () => {
		projectId ??= seedProject(workspace.id).then((p) => p.id);
		return projectId;
	};
	const issue = async () => (await seedIssue(workspace.id, await project(), owner.userId)).id;
	const page = async () => {
		const slug = `page-${crypto.randomUUID()}`;
		const { id } = await as("create_wiki_page", {
			title: "Page",
			slug,
			content: "# H\n\ntext",
			projectId: await project(),
		});
		return { id, slug };
	};
	const session = async () => {
		const issueId = await issue();
		const { id } = await as("register_agent", { issueId, name: "a" });
		return { issueId, agentId: id };
	};
	const comment = async () => {
		const issueId = await issue();
		const { id } = await as("add_comment", { issueId, body: "c" });
		return { issueId, commentId: id };
	};
	const sprint = async () =>
		(await as("create_sprint", { projectId: await project(), name: "s" })).id;
	const tag = async () => {
		const pid = await project();
		const { id } = await as("create_project_tag", { projectId: pid, name: "t" });
		return { projectId: pid, tagId: id };
	};
	const group = async () => (await as("create_group", { name: "g" })).id;
	const groupWithMember = async () => {
		const groupId = await group();
		const { userId } = await person("member");
		await as("add_group_member", { groupId, userId });
		return { groupId, userId };
	};
	const groupWithGrant = async () => {
		const groupId = await group();
		const pid = await project();
		await as("set_group_grant", { groupId, projectId: pid, role: "member" });
		return { groupId, projectId: pid };
	};
	const customField = async () =>
		(await as("create_custom_field_def", { key: "f", label: "F", type: "text" })).id;
	const taskType = async () => (await as("create_task_type", { key: "tt", name: "TT" })).id;
	const taskStatus = async () =>
		(await as("create_task_status", { key: "ts", name: "TS", category: "todo" })).id;
	const source = async () => {
		const pid = await project();
		const { id } = await as("create_feedback_source", { projectId: pid, name: "src" });
		return { projectId: pid, sourceId: id };
	};
	const feedback = async () => {
		const { projectId: pid, sourceId } = await source();
		const feedbackId = crypto.randomUUID();
		await env.DB.prepare(
			`INSERT INTO feedback (id, source_id, project_id, workspace_id, body, status, created_at)
			 VALUES (?, ?, ?, ?, 'b', 'new', 0)`
		)
			.bind(feedbackId, sourceId, pid, workspace.id)
			.run();
		return { projectId: pid, feedbackId };
	};
	const accessRequest = async () => {
		const requester = await seedUser(`${crypto.randomUUID()}@example.com`);
		const req = await requestWorkspaceAccess(
			{
				db: env.DB,
				kv: env.KV,
				r2: env.R2,
				workspaceId: "",
				userId: requester.id,
				role: "viewer",
				authKind: "human",
			},
			{ workspaceSlug: workspace.slug }
		);
		return { id: req.id };
	};

	return {
		workspace,
		owner,
		viewer,
		as,
		person,
		project,
		issue,
		page,
		session,
		comment,
		sprint,
		tag,
		group,
		groupWithMember,
		groupWithGrant,
		customField,
		taskType,
		taskStatus,
		source,
		feedback,
		accessRequest,
	};
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

// Arguments that succeed for a workspace owner, so a viewer's refusal comes from permissions
// and not from bad input or a missing row.
const CALLS: Record<string, (f: Fixture) => object | Promise<object>> = {
	post_message: () => ({ body: "hi" }),
	start_work: async (f) => ({ issue: await f.issue(), name: "a" }),
	finish_work: async (f) => {
		const { issueId, agentId } = await f.session();
		return { sessionId: agentId, issue: issueId };
	},
	register_agent: async (f) => ({ issueId: await f.issue(), name: "a" }),
	heartbeat_agent: async (f) => ({ id: (await f.session()).agentId }),
	end_agent: async (f) => ({ id: (await f.session()).agentId }),
	add_comment: async (f) => ({ issueId: await f.issue(), body: "c" }),
	update_comment: async (f) => ({ ...(await f.comment()), body: "d" }),
	delete_comment: (f) => f.comment(),
	create_custom_field_def: () => ({ key: "f", label: "F", type: "text" }),
	update_custom_field_def: async (f) => ({ id: await f.customField(), label: "G" }),
	delete_custom_field_def: async (f) => ({ id: await f.customField() }),
	create_feedback_source: async (f) => ({ projectId: await f.project(), name: "src" }),
	update_feedback_source: async (f) => ({ ...(await f.source()), name: "n" }),
	rotate_feedback_source_token: (f) => f.source(),
	revoke_feedback_source: (f) => f.source(),
	update_feedback_status: async (f) => ({ ...(await f.feedback()), status: "reviewed" }),
	convert_feedback_to_issue: (f) => f.feedback(),
	claim_files: async (f) => ({ issueId: await f.issue(), paths: ["a.ts"] }),
	release_files: async (f) => {
		const claim = { issueId: await f.issue(), paths: ["a.ts"] };
		await f.as("claim_files", claim);
		return claim;
	},
	create_link_attachment: async (f) => ({
		kind: "url",
		entityType: "issue",
		entityId: await f.issue(),
		url: "https://example.com",
	}),
	delete_attachment: async (f) => ({
		id: (
			await f.as("create_link_attachment", {
				kind: "url",
				entityType: "issue",
				entityId: await f.issue(),
				url: "https://example.com",
			})
		).id,
	}),
	create_group: () => ({ name: "g" }),
	update_group: async (f) => ({ id: await f.group(), name: "h" }),
	delete_group: async (f) => ({ id: await f.group() }),
	add_group_member: async (f) => ({
		groupId: await f.group(),
		userId: (await f.person("member")).userId,
	}),
	remove_group_member: (f) => f.groupWithMember(),
	set_group_grant: async (f) => ({
		groupId: await f.group(),
		projectId: await f.project(),
		role: "member",
	}),
	remove_group_grant: (f) => f.groupWithGrant(),
	claim_issue: (f) => f.session(),
	release_issue: async (f) => {
		const claim = await f.session();
		await f.as("claim_issue", claim);
		return claim;
	},
	create_issue_link: async (f) => ({
		sourceIssueId: await f.issue(),
		targetIssueId: await f.issue(),
		type: "blocks",
	}),
	create_issue_links: async (f) => ({
		links: [{ source: await f.issue(), target: await f.issue(), type: "blocks" }],
	}),
	delete_issue_link: async (f) => ({
		id: (
			await f.as("create_issue_link", {
				sourceIssueId: await f.issue(),
				targetIssueId: await f.issue(),
				type: "blocks",
			})
		).id,
	}),
	create_issue: async (f) => ({ projectId: await f.project(), title: "t" }),
	create_issues: async (f) => ({ projectId: await f.project(), items: [{ title: "t" }] }),
	update_issue: async (f) => ({ id: await f.issue(), title: "u" }),
	rank_issue: async (f) => ({ id: await f.issue(), afterId: await f.issue() }),
	delete_issue: async (f) => ({ id: await f.issue() }),
	compose_playbook: async (f) => {
		const id = await f.issue();
		const row = await env.DB.prepare(
			"SELECT p.key || '-' || i.number AS ref FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ?"
		)
			.bind(id)
			.first<{ ref: string }>();
		return { name: "epic-goal", params: { epicRef: row?.ref } };
	},
	create_project_tag: async (f) => ({ projectId: await f.project(), name: "t" }),
	update_project_tag: async (f) => ({ ...(await f.tag()), name: "u" }),
	delete_project_tag: (f) => f.tag(),
	create_project: () => ({ name: "P", key: "NEW" }),
	update_project: async (f) => ({ id: await f.project(), name: "Q" }),
	delete_project: async (f) => ({ id: await f.project() }),
	set_project_access: async (f) => ({
		projectId: await f.project(),
		userId: (await f.person("member")).userId,
		role: "member",
	}),
	remove_project_access: async (f) => ({
		projectId: await f.project(),
		userId: (await f.person("member")).userId,
	}),
	create_sprint: async (f) => ({ projectId: await f.project(), name: "s" }),
	update_sprint: async (f) => ({ id: await f.sprint(), name: "r" }),
	complete_sprint: async (f) => {
		const id = await f.sprint();
		await f.as("update_sprint", { id, status: "active" });
		return { id };
	},
	delete_sprint: async (f) => ({ id: await f.sprint() }),
	move_issues_to_sprint: async (f) => ({
		issueIds: [await f.issue()],
		sprintId: await f.sprint(),
	}),
	create_task_status: () => ({ key: "ts", name: "TS", category: "todo" }),
	update_task_status: async (f) => ({ id: await f.taskStatus(), name: "U" }),
	delete_task_status: async (f) => ({ id: await f.taskStatus() }),
	create_task_type: () => ({ key: "tt", name: "TT" }),
	update_task_type: async (f) => ({ id: await f.taskType(), name: "U" }),
	delete_task_type: async (f) => ({ id: await f.taskType() }),
	backfill_wiki_links: () => ({}),
	mark_wiki_notifications_read: () => ({ all: true }),
	undelete_wiki_page: async (f) => {
		const { id, slug } = await f.page();
		await f.as("delete_wiki_page", { slug });
		return { id };
	},
	purge_wiki_trash: () => ({}),
	create_wiki_page: async (f) => ({ title: "N", projectId: await f.project() }),
	update_wiki_page: async (f) => ({ id: (await f.page()).id, title: "U" }),
	patch_wiki_page: async (f) => ({ id: (await f.page()).id, op: "append_to_page", text: "more" }),
	delete_wiki_page: async (f) => ({ slug: (await f.page()).slug }),
	verify_wiki_page: async (f) => ({ slug: (await f.page()).slug }),
	watch_wiki_page: async (f) => ({ slug: (await f.page()).slug }),
	unwatch_wiki_page: async (f) => ({ slug: (await f.page()).slug }),
	save_wiki_draft: async (f) => ({ slug: (await f.page()).slug, title: "d", content: "d" }),
	discard_wiki_draft: async (f) => ({ slug: (await f.page()).slug }),
	delete_workspace: (f) => ({ workspaceSlug: f.workspace.slug }),
	update_workspace: () => ({ name: "Renamed" }),
	invite_member: () => ({ email: `${crypto.randomUUID()}@example.com` }),
	remove_member: async (f) => ({ userId: (await f.person("member")).userId }),
	update_member_role: async (f) => ({
		userId: (await f.person("member")).userId,
		role: "viewer",
	}),
	update_member_permissions: async (f) => ({
		userId: (await f.person("member")).userId,
		canCreateProjects: true,
	}),
	update_workspace_brand: () => ({ displayName: "B" }),
	approve_access_request: (f) => f.accessRequest(),
	reject_access_request: (f) => f.accessRequest(),
};

const guarded = ALL_OPERATIONS.filter((o) => o.tier !== "read" && o.workspace !== false);

describe("role declarations", () => {
	it("lists every workspace-less operation, which has no role", () => {
		const found = ALL_OPERATIONS.filter((o) => o.workspace === false);
		expect(found.map((o) => o.id).sort()).toEqual(WORKSPACE_LESS);
	});

	it("builds every MCP tool from an operation", () => {
		const ids = ALL_OPERATIONS.map((o) => o.id);
		expect(coreMCPTools.map((t) => t.name).filter((n) => !ids.includes(n))).toEqual([]);
	});

	it("rejects a non-read operation without minRole, by type and at runtime", () => {
		const op = {
			id: "x",
			method: "POST",
			path: "/api/x",
			domain: "x",
			summary: "x",
			keywords: [],
			input: z.object({}),
			run: async () => null,
		} as const;
		// @ts-expect-error a write operation must declare minRole
		expect(() => defineOperation({ ...op, keywords: [], tier: "write" })).toThrow("minRole");
	});
});

describe("a workspace viewer with no project grant", () => {
	it("has a call here for every non-read operation", () => {
		expect(Object.keys(CALLS).sort()).toEqual(guarded.map((o) => o.id).sort());
		expect(Object.keys(VIEWER_ACCEPTED).filter((id) => !(id in CALLS))).toEqual([]);
		expect(Object.keys(VIEWER_ITEMIZED).filter((id) => !(id in CALLS))).toEqual([]);
	});

	it.each(guarded.map((o) => o.id))("%s", async (id) => {
		const f = await fixture();
		const args = await CALLS[id](f);
		const outcome = await toolFor(id)
			.handler(args, f.viewer)
			.then(
				(value) => ({ refused: false as const, value }),
				(error: unknown) => ({ refused: true as const, error })
			);
		if (id in VIEWER_ACCEPTED) {
			expect(outcome.refused).toBe(false);
			if (id === "release_files") {
				const held = await env.DB.prepare(
					"SELECT COUNT(*) AS n FROM issue_file_claims WHERE workspace_id = ? AND released_at IS NULL"
				)
					.bind(f.workspace.id)
					.first<{ n: number }>();
				expect(held?.n).toBe(1);
			}
			return;
		}
		if (id in VIEWER_ITEMIZED) {
			expect(outcome.refused).toBe(false);
			if (!outcome.refused) {
				const results = (outcome.value as { results: Array<{ error?: unknown }> }).results;
				expect(results.length).toBeGreaterThan(0);
				expect(results.every((result) => result.error !== undefined)).toBe(true);
			}
			const written = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM issue_links WHERE workspace_id = ?"
			)
				.bind(f.workspace.id)
				.first<{ n: number }>();
			expect(written?.n).toBe(0);
			await toolFor(id).handler(args, f.owner);
			return;
		}
		expect(outcome.refused).toBe(true);
		if (outcome.refused) {
			expect([ForbiddenError, NotFoundError]).toContain((outcome.error as Error).constructor);
		}
		await toolFor(id).handler(args, f.owner);
	});
});
