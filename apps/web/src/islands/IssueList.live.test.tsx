import { act, cleanup, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetLiveForTests } from "../lib/live";
import { getFeatureConfig } from "../utils/brand";
import type { Issue, TaskStatus } from "./board-utils";
import IssueList from "./IssueList";

vi.mock("../utils/brand", () => ({ getFeatureConfig: vi.fn() }));

const FEATURES_ON = { realtime: { enabled: true } };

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

	sentJson(): Array<Record<string, unknown>> {
		return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
	}
}

const PROJECTS = [{ id: "proj-1", key: "PROJ", name: "Project", description: null, color: null }];

const STATUSES: TaskStatus[] = [
	{ id: "st-todo", key: "todo", name: "Todo", category: "todo", color: null },
	{ id: "st-done", key: "done", name: "Done", category: "done", color: null },
];

function issue(number: number, overrides: Partial<Issue> = {}): Issue {
	return {
		id: `i${number}`,
		number,
		title: `Issue ${number}`,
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
		updated_at: 1000,
		created_at: 1000,
		rank: `0|${String(number).padStart(4, "0")}`,
		...overrides,
	};
}

interface ListFixture {
	issues: Issue[];
	total: number;
	issueUrls: URLSearchParams[];
	fetchMock: ReturnType<typeof vi.fn>;
}

function setupFetch(viewerEmail = "real@example.com"): ListFixture {
	const fixture: ListFixture = {
		issues: [issue(1, { title: "Alpha issue" })],
		total: 1,
		issueUrls: [],
		fetchMock: vi.fn(),
	};
	fixture.fetchMock.mockImplementation((url: string) => {
		const u = String(url);
		const qs = new URL(u, "http://x").searchParams;
		const ok = (body: unknown) =>
			Promise.resolve({ ok: true, status: 200, json: async () => body });
		if (u.includes("/auth/me")) return ok({ user: { id: "u1", email: viewerEmail, name: "Me" } });
		if (u.includes("/api/task-statuses")) return ok(STATUSES);
		if (u.includes("/api/task-types")) return ok([]);
		if (u.includes("/tags")) return ok({ items: [] });
		if (u.includes("/api/sprints?")) return ok({ items: [] });
		if (u.includes("/api/projects?orderBy=recent")) return ok(PROJECTS);
		if (u.includes("/api/workspaces/")) {
			return ok({
				members: [],
				currentUserRole: "owner",
				currentUserCanCreateProjects: true,
			});
		}
		if (u.includes("/api/issues")) {
			fixture.issueUrls.push(qs);
			if (qs.get("category") === "done") {
				return ok({
					items: fixture.issues.filter((i) => i.status_category === "done"),
					nextCursor: null,
					total: fixture.issues.filter((i) => i.status_category === "done").length,
				});
			}
			if (qs.get("open") === "true") {
				return ok({
					items: fixture.issues.filter((i) => i.status_category !== "done"),
					nextCursor: null,
					total: fixture.issues.filter((i) => i.status_category !== "done").length,
				});
			}
			return ok({ items: fixture.issues, nextCursor: null, total: fixture.total });
		}
		return ok({});
	});
	vi.stubGlobal("fetch", fixture.fetchMock);
	return fixture;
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
	await settle();
	return ws;
}

beforeEach(() => {
	__resetLiveForTests();
	MockWebSocket.instances = [];
	vi.stubGlobal("WebSocket", MockWebSocket);
	vi.mocked(getFeatureConfig).mockClear();
	vi.mocked(getFeatureConfig).mockResolvedValue(FEATURES_ON);
	localStorage.clear();
	localStorage.setItem("issues-view", "list");
	history.replaceState(null, "", "/issues?project=PROJ&status=st-todo");
});

afterEach(() => {
	cleanup();
	__resetLiveForTests();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("IssueList live view", () => {
	it("subscribes to the project's issue events and reconciles the filtered list", async () => {
		const fixture = setupFetch();
		render(<IssueList workspaceSlug="ws" />);
		await screen.findByText("Alpha issue");
		expect(screen.getByText("1 issue in PROJ")).toBeTruthy();

		await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
		const ws = MockWebSocket.instances[0];
		await act(async () => {
			ws.open();
			ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		});
		expect(ws.sentJson()[0]).toEqual({
			action: "subscribe",
			projects: ["proj-1"],
			eventTypes: ["issue.*"],
		});
		await settle();

		const requestsBefore = fixture.issueUrls.length;
		fixture.issues = [issue(1, { title: "Alpha issue" }), issue(2, { title: "New live issue" })];
		fixture.total = 2;
		await act(async () => {
			ws.receive({
				type: "issue.created",
				projectId: "proj-1",
				data: { id: "i2", number: 2, title: "New live issue", status: "todo" },
			});
		});

		// The live refresh is throttled to at most one walk per minimum interval.
		await screen.findByText("New live issue", undefined, { timeout: 3_000 });
		await screen.findByText("2 issues in PROJ", undefined, { timeout: 3_000 });
		expect(fixture.issueUrls.length).toBeGreaterThan(requestsBefore);
		for (const qs of fixture.issueUrls) {
			expect(qs.get("project")).toBe("proj-1");
			expect(qs.get("statusIds")).toBe("st-todo");
			expect(qs.get("limit")).toBe("30");
		}

		// A deleted issue leaves the visible filtered list and the count follows.
		fixture.issues = [issue(1, { title: "Alpha issue" })];
		fixture.total = 1;
		await act(async () => {
			ws.receive({
				type: "issue.deleted",
				projectId: "proj-1",
				data: { id: "i2" },
			});
		});
		await waitFor(() => expect(screen.queryByText("New live issue")).toBeNull(), {
			timeout: 3_000,
		});
		expect(await screen.findByText("1 issue in PROJ", undefined, { timeout: 3_000 })).toBeTruthy();
	});

	it("moves a card between board columns and updates the counts on a status hint", async () => {
		localStorage.setItem("issues-view", "board");
		const fixture = setupFetch();
		render(<IssueList workspaceSlug="ws" />);
		await screen.findByText("Alpha issue");
		await connectLive();

		expect(
			within(screen.getByRole("region", { name: "Todo column" })).getByText("Alpha issue")
		).toBeTruthy();
		expect(
			within(screen.getByRole("region", { name: "Done column" })).queryByText("Alpha issue")
		).toBeNull();

		fixture.issues = [
			issue(1, {
				title: "Alpha issue",
				status_id: "st-done",
				status_key: "done",
				status_name: "Done",
				status_category: "done",
			}),
		];
		fixture.total = 1;
		await act(async () => {
			MockWebSocket.instances[0].receive({
				type: "issue.status_changed",
				projectId: "proj-1",
				data: { id: "i1", updates: { statusId: "st-done" } },
			});
		});

		await waitFor(
			() =>
				expect(
					within(screen.getByRole("region", { name: "Done column" })).getByText("Alpha issue")
				).toBeTruthy(),
			{ timeout: 3_000 }
		);
		expect(
			within(screen.getByRole("region", { name: "Todo column" })).queryByText("Alpha issue")
		).toBeNull();
		expect(await screen.findByText("1 issue in PROJ")).toBeTruthy();
	});

	it("opens no socket when realtime is disabled", async () => {
		vi.mocked(getFeatureConfig).mockResolvedValue({
			realtime: { enabled: false },
		});
		const fixture = setupFetch();
		render(<IssueList workspaceSlug="ws" />);
		await screen.findByText("Alpha issue");
		await settle();
		expect(MockWebSocket.instances).toHaveLength(0);
		expect(fixture.issueUrls.length).toBeGreaterThan(0);
	});

	it("opens no socket for the shared public viewer", async () => {
		const fixture = setupFetch("public-viewer@projektor.local");
		render(<IssueList workspaceSlug="ws" />);
		await screen.findByText("Alpha issue");
		await settle();
		expect(MockWebSocket.instances).toHaveLength(0);
		expect(fixture.issueUrls.length).toBeGreaterThan(0);
	});
});
