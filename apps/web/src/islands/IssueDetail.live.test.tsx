import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetLiveForTests } from "../lib/live";
import { __resetProjectStoreForTests } from "../lib/project-context";
import { getFeatureConfig } from "../utils/brand";
import { draftKey, loadDraft, saveDraft } from "../utils/drafts";
import IssueDetail from "./IssueDetail";

vi.mock("../utils/brand", () => ({ getFeatureConfig: vi.fn() }));

const FEATURES_ON = { realtime: { enabled: true } };
const FEATURES_OFF = { realtime: { enabled: false } };

class MockWebSocket {
	static instances: MockWebSocket[] = [];
	url: string;
	readyState = 0;
	sent: string[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;

	constructor(url: string) {
		this.url = url;
		MockWebSocket.instances.push(this);
	}

	send(data: string) {
		this.sent.push(data);
	}

	close() {
		this.readyState = 3;
	}

	open() {
		this.readyState = 1;
		this.onopen?.();
	}

	receive(message: unknown) {
		this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
	}

	serverClose(code = 1006, reason = "") {
		this.readyState = 3;
		this.onclose?.({ code, reason } as CloseEvent);
	}

	sentJson(): Array<Record<string, unknown>> {
		return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
	}
}

interface IssueFixture {
	id: string;
	number: number;
	title: string;
	body: string | null;
	priority: string;
	assignee_id: string | null;
	assignee_name: string | null;
	parent_id: string | null;
	project_id: string;
	project_key: string;
	project_name: string;
	type_key: string | null;
	type_name: string | null;
	status_id: string;
	status_key: string;
	status_name: string;
	status_category: string;
	sprint_id: string | null;
	created_at: number;
	updated_at: number;
	customFields: unknown[];
	labels: string[];
	tags: unknown[];
}

const BASE_ISSUE: IssueFixture = {
	id: "issue-1",
	number: 7,
	title: "Plain Task",
	body: "Original description",
	priority: "medium",
	assignee_id: null,
	assignee_name: null,
	parent_id: null,
	project_id: "proj-1",
	project_key: "PROJ",
	project_name: "Project",
	type_key: null,
	type_name: null,
	status_id: "st-todo",
	status_key: "todo",
	status_name: "Todo",
	status_category: "todo",
	sprint_id: null,
	created_at: 1000,
	updated_at: 1000,
	customFields: [],
	labels: [],
	tags: [],
};

const OWN_COMMENT = {
	id: "c-own",
	body: "My own earlier comment",
	author_id: "user-1",
	author_name: "Me",
	author_email: "me@example.com",
	created_at: 1000,
};

interface Fixture {
	issue: IssueFixture;
	comments: Array<typeof OWN_COMMENT>;
	issueFetches: number;
	commentFetches: number;
	failIssueFetch: boolean;
	failIssueStatus: number;
	deferIssueReads: boolean;
	pendingIssueReads: Array<(response: unknown) => void>;
	deferCommentReads: boolean;
	pendingCommentReads: Array<(response: unknown) => void>;
	authEmail: string;
	deferAuth: boolean;
	pendingAuth: Array<(response: unknown) => void>;
	fetchMock: ReturnType<typeof vi.fn>;
}

function setupFetch(comments: Array<typeof OWN_COMMENT> = [OWN_COMMENT]): Fixture {
	const fixture: Fixture = {
		issue: { ...BASE_ISSUE },
		comments: [...comments],
		issueFetches: 0,
		commentFetches: 0,
		failIssueFetch: false,
		failIssueStatus: 503,
		deferIssueReads: false,
		pendingIssueReads: [],
		deferCommentReads: false,
		pendingCommentReads: [],
		authEmail: "me@example.com",
		deferAuth: false,
		pendingAuth: [],
		fetchMock: vi.fn(),
	};
	fixture.fetchMock.mockImplementation((url: string, init?: RequestInit) => {
		const u = String(url);
		const ok = (body: unknown) =>
			Promise.resolve({ ok: true, status: 200, json: async () => body });
		if (u.includes("/comments")) {
			fixture.commentFetches++;
			if (fixture.deferCommentReads) {
				return new Promise((resolve) => fixture.pendingCommentReads.push(resolve));
			}
			return ok(fixture.comments);
		}
		if (u.includes("/links")) return ok([]);
		if (u.includes("/api/files")) return ok([]);
		if (u.includes("task-statuses")) {
			return ok([
				{ id: "st-todo", key: "todo", name: "Todo", category: "todo", color: null },
				{ id: "st-done", key: "done", name: "Done", category: "done", color: null },
			]);
		}
		if (u.includes("task-types")) return ok([]);
		if (u.includes("/auth/me")) {
			if (fixture.deferAuth) {
				return new Promise((resolve) => fixture.pendingAuth.push(resolve));
			}
			return ok({ user: { id: "user-1", email: fixture.authEmail, name: "Me" } });
		}
		if (u.includes("/api/workspaces/")) return ok({ members: [] });
		if (u.includes("/api/sprints")) return ok({ items: [] });
		if (u.includes("?parentId=")) return ok({ items: [] });
		if (u.includes("/api/issues/issue-1")) {
			if (!init?.method || init.method === "GET") {
				fixture.issueFetches++;
				if (fixture.failIssueFetch) {
					return Promise.resolve({
						ok: false,
						status: fixture.failIssueStatus,
						json: async () => ({ error: "unavailable" }),
					});
				}
				if (fixture.deferIssueReads) {
					return new Promise((resolve) => fixture.pendingIssueReads.push(resolve));
				}
			}
			return ok(fixture.issue);
		}
		if (u.includes("/api/issues/PROJ-7")) {
			if (!init?.method || init.method === "GET") fixture.issueFetches++;
			return ok(fixture.issue);
		}
		if (u.includes("/api/issues?")) return ok({ items: [] });
		return ok({});
	});
	vi.stubGlobal("fetch", fixture.fetchMock);
	return fixture;
}

function issueOk(issue: IssueFixture) {
	return { ok: true, status: 200, json: async () => issue };
}

function commentsOk(comments: Array<typeof OWN_COMMENT>) {
	return { ok: true, status: 200, json: async () => comments };
}

function authOk(email: string, id = "user-1") {
	return {
		ok: true,
		status: 200,
		json: async () => ({ user: { id, email, name: "Me" } }),
	};
}

async function settle(ms = 140) {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
}

async function connectLive(): Promise<MockWebSocket> {
	await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
	const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1];
	await act(async () => {
		ws.open();
		ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
	});
	// Let the subscribe-ack resync burst settle before counting requests.
	await settle();
	return ws;
}

beforeEach(() => {
	__resetProjectStoreForTests();
	__resetLiveForTests();
	MockWebSocket.instances = [];
	vi.stubGlobal("WebSocket", MockWebSocket);
	vi.mocked(getFeatureConfig).mockClear();
	vi.mocked(getFeatureConfig).mockResolvedValue(FEATURES_ON);
	history.replaceState(null, "", "/issues/view?id=issue-1");
	localStorage.clear();
});

afterEach(() => {
	cleanup();
	__resetLiveForTests();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function renderDetail(fixture: Fixture) {
	render(<IssueDetail issueId="issue-1" workspaceSlug="ws" />);
	await screen.findByText("Plain Task");
	return fixture;
}

describe("IssueDetail live view", () => {
	it("opens one project/type-filtered socket and rereads the issue and comments", async () => {
		const fixture = setupFetch();
		await renderDetail(fixture);
		const ws = await connectLive();

		expect(ws.url).toBe(`ws://${location.host}/api/realtime?workspace=ws`);
		expect(ws.sentJson()[0]).toEqual({
			action: "subscribe",
			projects: ["proj-1"],
			eventTypes: ["comment.*", "issue.*"],
		});
	});

	it("adds a new comment from the live hint and coalesces a burst", async () => {
		const fixture = setupFetch();
		await renderDetail(fixture);
		const ws = await connectLive();
		const before = fixture.commentFetches;

		fixture.comments = [
			...fixture.comments,
			{
				id: "c-new",
				body: "Live reply from elsewhere",
				author_id: "user-2",
				author_name: "Other",
				author_email: "other@example.com",
				created_at: 2000,
			},
		];
		await act(async () => {
			ws.receive({
				type: "comment.created",
				projectId: "proj-1",
				data: { id: "c-new", issueId: "issue-1", authorId: "user-2" },
			});
			ws.receive({
				type: "comment.updated",
				projectId: "proj-1",
				data: { id: "c-own", issueId: "issue-1" },
			});
			ws.receive({
				type: "comment.created",
				projectId: "proj-1",
				data: { id: "c-new2", issueId: "issue-1", authorId: "user-3" },
			});
		});

		await screen.findByText("Live reply from elsewhere");
		expect(fixture.commentFetches).toBe(before + 1);
	});

	it("updates changed issue fields and comments without touching an unsaved draft", async () => {
		const fixture = setupFetch();
		const commentKey = draftKey("ws", "issue-1", "comment");
		saveDraft(commentKey, "Half-typed reply");
		await renderDetail(fixture);
		const ws = await connectLive();

		fixture.issue = { ...fixture.issue, title: "Renamed elsewhere" };
		fixture.comments = [
			...fixture.comments,
			{
				id: "c-live",
				body: "Another reply",
				author_id: "user-2",
				author_name: "Other",
				author_email: "other@example.com",
				created_at: 3000,
			},
		];
		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { title: "Renamed elsewhere" } },
			});
			ws.receive({
				type: "comment.created",
				projectId: "proj-1",
				data: { id: "c-live", issueId: "issue-1", authorId: "user-2" },
			});
		});

		await screen.findByRole("heading", { name: "Renamed elsewhere" });
		await screen.findByText("Another reply");
		// The comment draft is untouched by the live reread.
		expect(loadDraft(commentKey)).toBe("Half-typed reply");
		expect(screen.queryByText(/was updated while you were editing/)).toBeNull();
	});

	it("shows a conflict instead of overwriting when the body changes while a draft exists", async () => {
		const fixture = setupFetch();
		const bodyKey = draftKey("ws", "issue-1", "body");
		saveDraft(bodyKey, "My unsaved description change");
		await renderDetail(fixture);
		await screen.findByText(/You have an unsaved description edit/);
		const ws = await connectLive();

		fixture.issue = { ...fixture.issue, body: "Changed elsewhere" };
		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { body: "Changed elsewhere" } },
			});
		});

		await screen.findByText(/This issue was updated while you were editing/);
		expect(loadDraft(bodyKey)).toBe("My unsaved description change");
		await screen.findByText(/You have an unsaved description edit/);
		// The authoritative body is reread behind the draft.
		await screen.findByText("Changed elsewhere");

		act(() => {
			screen.getByRole("button", { name: "Dismiss" }).click();
		});
		expect(screen.queryByText(/This issue was updated while you were editing/)).toBeNull();
	});

	it("does not show a conflict when nobody is editing the changed field", async () => {
		const fixture = setupFetch();
		await renderDetail(fixture);
		const ws = await connectLive();

		fixture.issue = { ...fixture.issue, body: "Changed with no draft" };
		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { body: "Changed with no draft" } },
			});
		});

		await screen.findByText("Changed with no draft");
		expect(screen.queryByText(/was updated while you were editing/)).toBeNull();
	});

	it("skips an already-rendered comment echo but refetches a same-author comment from another tab", async () => {
		const fixture = setupFetch();
		await renderDetail(fixture);
		await screen.findByText("My own earlier comment");
		const ws = await connectLive();
		// Let the initial resync finish.
		await settle();
		const issueBefore = fixture.issueFetches;
		const commentBefore = fixture.commentFetches;

		// The echo of a comment already in the local list is skipped.
		await act(async () => {
			ws.receive({
				type: "comment.created",
				projectId: "proj-1",
				data: { id: "c-own", issueId: "issue-1", authorId: "user-1" },
			});
			// Echo of a title/priority write already reflected locally.
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { priority: "medium" } },
			});
		});
		await settle();
		expect(fixture.commentFetches).toBe(commentBefore);
		expect(fixture.issueFetches).toBe(issueBefore);

		// The same author posting from another tab/device is not in the local list yet.
		fixture.comments = [
			...fixture.comments,
			{
				id: "c-other-tab",
				body: "Posted from another tab",
				author_id: "user-1",
				author_name: "Me",
				author_email: "me@example.com",
				created_at: 4000,
			},
		];
		await act(async () => {
			ws.receive({
				type: "comment.created",
				projectId: "proj-1",
				data: { id: "c-other-tab", issueId: "issue-1", authorId: "user-1" },
			});
		});
		await screen.findByText("Posted from another tab");
		expect(fixture.commentFetches).toBe(commentBefore + 1);

		// Another writer's issue change still triggers a read.
		fixture.issue = { ...fixture.issue, priority: "high" };
		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { priority: "high" } },
			});
		});
		await waitFor(() => expect(fixture.issueFetches).toBe(issueBefore + 1));
	});

	it("keeps the rendered issue and draft through a transient live refetch failure, then recovers", async () => {
		const fixture = setupFetch();
		const commentKey = draftKey("ws", "issue-1", "comment");
		saveDraft(commentKey, "Still typing");
		await renderDetail(fixture);
		const ws = await connectLive();
		await settle();

		fixture.failIssueFetch = true;
		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { title: "Rebuilt elsewhere" } },
			});
		});
		await settle();
		// The background failure is silent: the issue and the unsaved draft stay on screen.
		expect(screen.getByText("Plain Task")).toBeTruthy();
		expect(screen.queryByText(/Failed to load issue/)).toBeNull();
		expect(loadDraft(commentKey)).toBe("Still typing");

		fixture.failIssueFetch = false;
		fixture.issue = { ...fixture.issue, title: "Recovered title" };
		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { title: "Recovered title" } },
			});
		});
		await screen.findByRole("heading", { name: "Recovered title" });
		expect(screen.queryByText(/Failed to load issue/)).toBeNull();
		expect(loadDraft(commentKey)).toBe("Still typing");
	});

	it("shows an explicit deleted/not-found state on issue.deleted", async () => {
		const fixture = setupFetch();
		await renderDetail(fixture);
		const ws = await connectLive();
		const fetchesBefore = fixture.issueFetches;

		await act(async () => {
			ws.receive({
				type: "issue.deleted",
				projectId: "proj-1",
				data: { id: "issue-1" },
			});
		});

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toMatch(/deleted or is no longer available/i);
		expect(screen.getByRole("link", { name: "Back to issues" })).toBeTruthy();
		expect(screen.queryByText("Plain Task")).toBeNull();
		// No pointless reread of an issue the hub just told us is gone.
		expect(fixture.issueFetches).toBe(fetchesBefore);
	});

	it("shows the deleted state when a silent live read returns 404", async () => {
		const fixture = setupFetch();
		await renderDetail(fixture);
		const ws = await connectLive();
		fixture.failIssueFetch = true;
		fixture.failIssueStatus = 404;

		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { title: "Gone elsewhere" } },
			});
		});

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toMatch(/deleted or is no longer available/i);
		expect(screen.queryByText("Plain Task")).toBeNull();
	});

	it("keeps initial load failures fatal", async () => {
		const fixture = setupFetch();
		fixture.failIssueFetch = true;
		render(<IssueDetail issueId="issue-1" workspaceSlug="ws" />);
		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toMatch(/Failed to load issue/);
		expect(fixture.issueFetches).toBe(1);
	});

	it("resubscribes and rereads after a dropped connection", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0);
		const fixture = setupFetch();
		await renderDetail(fixture);
		const ws = await connectLive();
		const before = fixture.issueFetches;

		await act(async () => {
			ws.serverClose(1006);
		});
		await waitFor(() => expect(MockWebSocket.instances.length).toBe(2));
		const second = MockWebSocket.instances[1];
		await act(async () => {
			second.open();
			second.receive({ type: "subscribed", filters: {}, timestamp: 2 });
		});
		await waitFor(() => expect(fixture.issueFetches).toBeGreaterThan(before));
		expect(second.sentJson()[0]).toEqual({
			action: "subscribe",
			projects: ["proj-1"],
			eventTypes: ["comment.*", "issue.*"],
		});
	});

	it("ignores the echo of its own status change and reads another writer's", async () => {
		const fixture = setupFetch();
		await renderDetail(fixture);
		await screen.findByRole("combobox", { name: /^Change status(:|$)/ });
		const ws = await connectLive();
		await settle();
		const before = fixture.issueFetches;

		fireEvent.click(screen.getByRole("combobox", { name: /^Change status(:|$)/ }));
		fireEvent.click(await screen.findByRole("option", { name: "Done" }));
		await waitFor(() =>
			expect(
				fixture.fetchMock.mock.calls.some(
					([url, init]) =>
						String(url).includes("/api/issues/issue-1") &&
						(init as RequestInit | undefined)?.method === "PATCH"
				)
			).toBe(true)
		);

		await act(async () => {
			ws.receive({
				type: "issue.status_changed",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { statusId: "st-done" } },
			});
		});
		await settle();
		expect(fixture.issueFetches).toBe(before);

		fixture.issue = {
			...fixture.issue,
			status_id: "st-todo",
			status_key: "todo",
			status_name: "Todo",
			status_category: "todo",
		};
		await act(async () => {
			ws.receive({
				type: "issue.status_changed",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { statusId: "st-todo" } },
			});
		});
		await waitFor(() => expect(fixture.issueFetches).toBe(before + 1));
	});

	it("queues a follow-up read when a change hint arrives during an in-flight issue read", async () => {
		const fixture = setupFetch();
		await renderDetail(fixture);
		const ws = await connectLive();
		await settle();
		fixture.deferIssueReads = true;
		fixture.pendingIssueReads = [];
		const before = fixture.issueFetches;

		// First title change starts and holds the first live read.
		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { title: "First change" } },
			});
		});
		await settle(140);
		expect(fixture.issueFetches).toBe(before + 1);
		expect(fixture.pendingIssueReads).toHaveLength(1);

		// A second change arrives past the burst window while the first GET is held.
		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { title: "Second change" } },
			});
		});
		await settle(140);
		// No concurrent GET: api-client would otherwise dedupe it onto the stale read.
		expect(fixture.issueFetches).toBe(before + 1);
		expect(fixture.pendingIssueReads).toHaveLength(1);

		// Releasing the first response starts exactly one follow-up read.
		const firstRead = fixture.pendingIssueReads.shift();
		expect(firstRead).toBeDefined();
		await act(async () => {
			firstRead?.(issueOk({ ...fixture.issue, title: "First change" }));
		});
		await waitFor(() => expect(fixture.pendingIssueReads).toHaveLength(1));
		expect(fixture.issueFetches).toBe(before + 2);

		const secondRead = fixture.pendingIssueReads.shift();
		expect(secondRead).toBeDefined();
		await act(async () => {
			secondRead?.(issueOk({ ...fixture.issue, title: "Second change" }));
		});
		await screen.findByRole("heading", { name: "Second change" });
		await settle();
		expect(fixture.issueFetches).toBe(before + 2);
	});

	it("invalidates an in-flight issue read when issue.deleted arrives", async () => {
		const fixture = setupFetch();
		await renderDetail(fixture);
		const ws = await connectLive();
		await settle();
		fixture.deferIssueReads = true;
		fixture.pendingIssueReads = [];
		const before = fixture.issueFetches;

		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { title: "Before delete" } },
			});
		});
		await settle(140);
		expect(fixture.pendingIssueReads).toHaveLength(1);
		const staleRead = fixture.pendingIssueReads.shift();

		await act(async () => {
			ws.receive({
				type: "issue.deleted",
				projectId: "proj-1",
				data: { id: "issue-1" },
			});
		});
		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toMatch(/deleted or is no longer available/i);

		// The late successful response must not restore the issue or clear the deleted state.
		await act(async () => {
			staleRead?.(issueOk({ ...fixture.issue, title: "Stale restored" }));
		});
		await settle();
		expect(screen.getByRole("alert").textContent).toMatch(/deleted or is no longer available/i);
		expect(screen.queryByRole("heading", { name: "Stale restored" })).toBeNull();
		expect(fixture.issueFetches).toBe(before + 1);
	});

	it("serializes comment reads during a burst and preserves drafts", async () => {
		const fixture = setupFetch();
		const commentKey = draftKey("ws", "issue-1", "comment");
		const bodyKey = draftKey("ws", "issue-1", "body");
		saveDraft(commentKey, "Composer draft");
		saveDraft(bodyKey, "Body draft");
		await renderDetail(fixture);
		await screen.findByText("My own earlier comment");
		await screen.findByText(/You have an unsaved description edit/);
		const ws = await connectLive();
		await settle();
		fixture.deferCommentReads = true;
		fixture.pendingCommentReads = [];
		const before = fixture.commentFetches;

		// First comment hint starts and holds read #1.
		await act(async () => {
			ws.receive({
				type: "comment.created",
				projectId: "proj-1",
				data: { id: "c-1", issueId: "issue-1", authorId: "user-2" },
			});
		});
		await settle(140);
		expect(fixture.commentFetches).toBe(before + 1);
		expect(fixture.pendingCommentReads).toHaveLength(1);

		// A second hint arrives while read #1 is held: it must queue, not go out concurrently.
		await act(async () => {
			ws.receive({
				type: "comment.created",
				projectId: "proj-1",
				data: { id: "c-2", issueId: "issue-1", authorId: "user-3" },
			});
		});
		await settle(140);
		expect(fixture.commentFetches).toBe(before + 1);
		expect(fixture.pendingCommentReads).toHaveLength(1);

		const c1 = {
			...OWN_COMMENT,
			id: "c-1",
			body: "First live comment",
			author_id: "user-2",
			author_name: "Other",
			author_email: "other@example.com",
			created_at: 2000,
		};
		const c2 = {
			...OWN_COMMENT,
			id: "c-2",
			body: "Second live comment",
			author_id: "user-3",
			author_name: "Third",
			author_email: "third@example.com",
			created_at: 3000,
		};
		await act(async () => {
			fixture.pendingCommentReads.shift()?.(commentsOk([...fixture.comments, c1]));
		});
		await waitFor(() => expect(fixture.pendingCommentReads).toHaveLength(1));
		expect(fixture.commentFetches).toBe(before + 2);
		await act(async () => {
			fixture.pendingCommentReads.shift()?.(commentsOk([...fixture.comments, c1, c2]));
		});

		await screen.findByText("Second live comment");
		expect(screen.getByText("First live comment")).toBeTruthy();
		expect(loadDraft(commentKey)).toBe("Composer draft");
		expect(loadDraft(bodyKey)).toBe("Body draft");
		expect(screen.getByText(/You have an unsaved description edit/)).toBeTruthy();
		expect(fixture.commentFetches).toBe(before + 2);
	});

	it("queues a reconnect resync read behind an in-flight read and keeps drafts", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0);
		const fixture = setupFetch();
		const bodyKey = draftKey("ws", "issue-1", "body");
		saveDraft(bodyKey, "Draft survives reconnect");
		await renderDetail(fixture);
		await screen.findByText(/You have an unsaved description edit/);
		const ws = await connectLive();
		await settle();
		fixture.deferIssueReads = true;
		fixture.pendingIssueReads = [];
		const before = fixture.issueFetches;

		// A change hint starts and holds a read.
		await act(async () => {
			ws.receive({
				type: "issue.updated",
				projectId: "proj-1",
				data: { id: "issue-1", updates: { title: "After hint" } },
			});
		});
		await settle(140);
		expect(fixture.pendingIssueReads).toHaveLength(1);
		const heldRead = fixture.pendingIssueReads.shift();

		// Reconnect: the subscribe acknowledgement resync queues behind the held read.
		await act(async () => {
			ws.serverClose(1006);
		});
		await waitFor(() => expect(MockWebSocket.instances.length).toBe(2), { timeout: 2_500 });
		const second = MockWebSocket.instances[1];
		await act(async () => {
			second.open();
			second.receive({ type: "subscribed", filters: {}, timestamp: 2 });
		});
		await settle(140);
		expect(fixture.pendingIssueReads).toHaveLength(0);
		expect(fixture.issueFetches).toBe(before + 1);

		// Releasing the held read starts exactly one follow-up read for the resync.
		await act(async () => {
			heldRead?.(issueOk({ ...fixture.issue, title: "After hint" }));
		});
		await waitFor(() => expect(fixture.pendingIssueReads).toHaveLength(1));
		const resyncRead = fixture.pendingIssueReads.shift();
		await act(async () => {
			resyncRead?.(
				issueOk({ ...fixture.issue, title: "After resync", body: "Body changed elsewhere" })
			);
		});
		await screen.findByRole("heading", { name: "After resync" });
		await screen.findByText(/This issue was updated while you were editing/);
		expect(loadDraft(bodyKey)).toBe("Draft survives reconnect");
		expect(screen.getByText(/You have an unsaved description edit/)).toBeTruthy();
		expect(fixture.issueFetches).toBe(before + 2);
	});

	it("opens no realtime socket for the public viewer even when a seeded issue renders before /auth/me resolves", async () => {
		const fixture = setupFetch();
		fixture.deferAuth = true;
		history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");
		render(<IssueDetail workspaceSlug="ws" />);
		await screen.findByText("Plain Task");
		await waitFor(() => expect(fixture.pendingAuth).toHaveLength(1));
		await settle();
		// Identity is still unknown: no socket may be opened for a seeded/prefetched issue.
		expect(MockWebSocket.instances).toHaveLength(0);

		await act(async () => {
			fixture.pendingAuth.shift()?.(authOk("public-viewer@projektor.local", "public-viewer"));
		});
		await settle();
		// Identity resolved as the shared public viewer: still no socket, ever.
		expect(MockWebSocket.instances).toHaveLength(0);
		expect(screen.getByText("Plain Task")).toBeTruthy();
	});

	it("opens the realtime socket only after a normal user's identity resolves", async () => {
		const fixture = setupFetch();
		fixture.deferAuth = true;
		history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");
		render(<IssueDetail workspaceSlug="ws" />);
		await screen.findByText("Plain Task");
		await waitFor(() => expect(fixture.pendingAuth).toHaveLength(1));
		await settle();
		expect(MockWebSocket.instances).toHaveLength(0);

		await act(async () => {
			fixture.pendingAuth.shift()?.(authOk("me@example.com"));
		});
		const ws = await connectLive();
		expect(ws.url).toBe(`ws://${location.host}/api/realtime?workspace=ws`);
	});

	it("opens no socket and changes nothing when realtime is disabled", async () => {
		vi.mocked(getFeatureConfig).mockResolvedValue(FEATURES_OFF);
		const fixture = setupFetch();
		await renderDetail(fixture);
		await settle();
		expect(MockWebSocket.instances).toHaveLength(0);
		expect(fixture.issueFetches).toBe(1);
		expect(screen.getByText("Original description")).toBeTruthy();
	});
});
