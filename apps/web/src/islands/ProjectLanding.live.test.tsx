import { act, cleanup, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetLiveForTests } from "../lib/live";
import { __resetProjectStoreForTests } from "../lib/project-context";
import { getFeatureConfig } from "../utils/brand";
import ProjectLanding from "./ProjectLanding";

vi.mock("../utils/brand", () => ({ getFeatureConfig: vi.fn() }));
const apiIntercept = vi.hoisted(() => ({
	readIssues: null as null | ((path: string) => Promise<unknown> | null),
}));
vi.mock("../utils/api-client", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../utils/api-client")>();
	return {
		...actual,
		apiFetch: (path: string, opts?: Parameters<typeof actual.apiFetch>[1]) => {
			const intercepted = apiIntercept.readIssues?.(path);
			if (intercepted) return intercepted;
			return actual.apiFetch(path, opts);
		},
	};
});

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

const PROJECT = {
	id: "p1",
	name: "Projektor",
	key: "PROJ",
	slug: "projektor",
	description: "An issue tracker.",
	color: null,
	archivedAt: null,
	workspaceId: "w1",
	createdAt: 0,
	updatedAt: 0,
};

interface RecentIssue {
	id: string;
	number: number;
	title: string;
	project_key: string;
	status_name: string;
	status_key: string;
	status_category: string;
	updated_at: number;
}

const OLD_ISSUE: RecentIssue = {
	id: "i1",
	number: 1,
	title: "Fix the bug",
	project_key: "PROJ",
	status_name: "Todo",
	status_key: "todo",
	status_category: "todo",
	updated_at: 1000,
};

const FRESH_ISSUE: RecentIssue = {
	id: "i2",
	number: 2,
	title: "Fresh issue",
	project_key: "PROJ",
	status_name: "In Progress",
	status_key: "in_progress",
	status_category: "in_progress",
	updated_at: 5000,
};

interface Fixture {
	issues: RecentIssue[];
	flowMetricsCalls: number;
	issueCalls: number;
	fetchMock: ReturnType<typeof vi.fn>;
}

function setupFetch(viewerEmail = "real@example.com"): Fixture {
	const fixture: Fixture = {
		issues: [OLD_ISSUE],
		flowMetricsCalls: 0,
		issueCalls: 0,
		fetchMock: vi.fn(),
	};
	fixture.fetchMock.mockImplementation((url: string) => {
		const u = String(url);
		const ok = (body: unknown) =>
			Promise.resolve({ ok: true, status: 200, json: async () => body });
		if (u.includes("/auth/me")) {
			return ok({ user: { id: "u1", email: viewerEmail, name: "User" } });
		}
		if (u.includes("/flow-metrics")) {
			fixture.flowMetricsCalls++;
			return ok({ throughputOverTime: [], cfdOverTime: [] });
		}
		if (u.includes("/api/issues")) {
			fixture.issueCalls++;
			return ok({ items: fixture.issues });
		}
		if (u.includes("/api/wiki")) return ok([]);
		if (u.includes("/api/projects?orderBy=recent")) return ok([PROJECT]);
		if (u.includes("/api/workspaces/")) {
			return ok({ members: [], currentUserRole: "owner", currentUserCanCreateProjects: true });
		}
		return ok(PROJECT);
	});
	vi.stubGlobal("fetch", fixture.fetchMock);
	return fixture;
}

async function settle(ms = 160) {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
}

beforeEach(() => {
	__resetProjectStoreForTests();
	__resetLiveForTests();
	apiIntercept.readIssues = null;
	MockWebSocket.instances = [];
	vi.stubGlobal("WebSocket", MockWebSocket);
	vi.mocked(getFeatureConfig).mockClear();
	vi.mocked(getFeatureConfig).mockResolvedValue(FEATURES_ON);
	localStorage.clear();
	history.replaceState(null, "", "/projects/view?id=p1");
});

afterEach(() => {
	cleanup();
	__resetLiveForTests();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("ProjectLanding live view", () => {
	it("refreshes recent issues and flow counters on project issue hints", async () => {
		const fixture = setupFetch();
		render(<ProjectLanding workspaceSlug="ws" />);
		await screen.findByRole("heading", { name: "Projektor" });
		await screen.findByText("Fix the bug");

		await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
		const ws = MockWebSocket.instances[0];
		await act(async () => {
			ws.open();
			ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		});
		expect(ws.sentJson()[0]).toEqual({
			action: "subscribe",
			projects: ["p1"],
			eventTypes: ["issue.*"],
		});
		await settle();
		const flowCallsBefore = fixture.flowMetricsCalls;

		fixture.issues = [OLD_ISSUE, FRESH_ISSUE];
		await act(async () => {
			ws.receive({
				type: "issue.created",
				projectId: "p1",
				data: { id: "i2", number: 2, title: "Fresh issue", status: "in_progress" },
			});
		});

		await screen.findByText("Fresh issue");
		await waitFor(() => expect(fixture.flowMetricsCalls).toBeGreaterThan(flowCallsBefore));
		// The live refresh keeps the landing's surrounding wiki section intact.
		expect(screen.getByRole("heading", { name: "Recent Issues" })).toBeTruthy();
	});

	it("does not subscribe to another project's events for the landing", async () => {
		const fixture = setupFetch();
		render(<ProjectLanding workspaceSlug="ws" />);
		await screen.findByText("Fix the bug");
		await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
		const ws = MockWebSocket.instances[0];
		await act(async () => {
			ws.open();
			ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		});
		await settle();
		const issueCallsBefore = fixture.issueCalls;
		// An event for a different project must not trigger the landing's reconcile.
		await act(async () => {
			ws.receive({
				type: "issue.created",
				projectId: "other-project",
				data: { id: "x1", title: "Elsewhere" },
			});
		});
		await settle();
		expect(screen.queryByText("Elsewhere")).toBeNull();
		expect(fixture.issueCalls).toBe(issueCallsBefore);
	});

	it("opens no socket when realtime is disabled", async () => {
		vi.mocked(getFeatureConfig).mockResolvedValue({
			realtime: { enabled: false },
		});
		setupFetch();
		render(<ProjectLanding workspaceSlug="ws" />);
		await screen.findByText("Fix the bug");
		await settle();
		expect(MockWebSocket.instances).toHaveLength(0);
	});

	it("opens no socket for the shared public viewer", async () => {
		setupFetch("public-viewer@projektor.local");
		render(<ProjectLanding workspaceSlug="ws" />);
		await screen.findByText("Fix the bug");
		await settle();
		expect(MockWebSocket.instances).toHaveLength(0);
	});

	it("ignores an older recent-issues read that resolves after a newer one", async () => {
		const fixture = setupFetch();
		render(<ProjectLanding workspaceSlug="ws" />);
		await screen.findByText("Fix the bug");
		await waitFor(() => expect(MockWebSocket.instances.length).toBeGreaterThan(0));
		const ws = MockWebSocket.instances[0];
		await act(async () => {
			ws.open();
			ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		});
		await settle();

		const pending: Array<(value: unknown) => void> = [];
		apiIntercept.readIssues = (path) => {
			if (!path.includes("/api/issues")) return null;
			return new Promise((resolve) => pending.push(resolve));
		};
		await act(async () => {
			ws.receive({
				type: "issue.created",
				projectId: "p1",
				data: { id: "i2" },
			});
		});
		await waitFor(() => expect(pending).toHaveLength(1), {
			timeout: 1_500,
		});
		await act(async () => {
			ws.receive({
				type: "issue.created",
				projectId: "p1",
				data: { id: "i3" },
			});
		});
		await waitFor(() => expect(pending).toHaveLength(2), {
			timeout: 1_500,
		});

		// Resolve the newer read first, then the older one.
		await act(async () => {
			pending[1]({ items: [FRESH_ISSUE] });
		});
		await screen.findByText("Fresh issue");
		await act(async () => {
			pending[0]({ items: [OLD_ISSUE] });
		});
		await settle();
		expect(screen.getByText("Fresh issue")).toBeTruthy();
		expect(screen.queryByText("Fix the bug")).toBeNull();
		apiIntercept.readIssues = null;
		expect(fixture.issueCalls).toBeGreaterThan(0);
	});
});
