import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { useEffect, useState } from "preact/hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetLiveForTests, subscribeLive } from "../../lib/live";
import { getFeatureConfig } from "../../utils/brand";
import type { Issue } from "../board-utils";
import CreateIssueModal from "./CreateIssueModal";
import { useCreateIssueModal } from "./useCreateIssueModal";

vi.mock("../../utils/brand", () => ({ getFeatureConfig: vi.fn() }));

class MockWebSocket {
	static instances: MockWebSocket[] = [];
	readyState = 0;
	sent: string[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;

	constructor() {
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
}

const PROJECTS = [{ id: "p1", key: "PROJ", name: "Projektor", description: null, color: null }];

function Harness() {
	const [issues, setIssues] = useState<Issue[]>([]);
	const modal = useCreateIssueModal({
		workspaceSlug: "ws",
		filterProject: "",
		projects: PROJECTS,
		statuses: [],
		taskTypes: [],
		setIssues,
	});
	useEffect(() => {
		modal.openCreateModal();
	}, []);
	return (
		<>
			<CreateIssueModal {...modal} projects={PROJECTS} taskTypes={[]} statuses={[]} />
			<ul>
				{issues.map((i) => (
					<li key={i.id}>{i.title}</li>
				))}
			</ul>
		</>
	);
}

beforeEach(() => {
	__resetLiveForTests();
	MockWebSocket.instances = [];
	vi.stubGlobal("WebSocket", MockWebSocket);
	vi.mocked(getFeatureConfig).mockResolvedValue({
		realtime: { enabled: true },
	});
});

afterEach(() => {
	cleanup();
	__resetLiveForTests();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("useCreateIssueModal — own issue.created echo", () => {
	it("ignores the echo of the issue it just optimistically added", async () => {
		const onEvent = vi.fn();
		const off = subscribeLive({ projects: ["p1"], eventTypes: ["issue.created"], onEvent }, "ws");
		await waitFor(() => expect(MockWebSocket.instances.length).toBe(1));
		const ws = MockWebSocket.instances[0];
		act(() => {
			ws.open();
			ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		});

		let resolveCreate: ((value: unknown) => void) | null = null;
		let postSeen = false;
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string, init?: RequestInit) => {
				const u = String(url);
				const ok = (body: unknown) =>
					Promise.resolve({ ok: true, status: 200, json: async () => body });
				if (u.includes("/api/workspaces/")) return ok({ members: [] });
				if (u.includes("/tags")) return ok({ items: [] });
				if (u.includes("/api/issues") && init?.method === "POST") {
					postSeen = true;
					return new Promise((resolve) => {
						resolveCreate = resolve;
					});
				}
				return ok({});
			})
		);

		render(<Harness />);
		fireEvent.input(screen.getByPlaceholderText("Issue title"), {
			target: { value: "Created live title" },
		});
		fireEvent.click(screen.getByRole("button", { name: /create issue/i }));
		await waitFor(() => expect(postSeen).toBe(true));

		// The hub broadcast beats the HTTP response: the id is not known yet, so the
		// title/project pair identifies the echo.
		act(() => {
			ws.receive({
				type: "issue.created",
				projectId: "p1",
				data: { id: "new-1", number: 7, title: "Created live title", status: "todo" },
			});
		});
		expect(onEvent).not.toHaveBeenCalled();

		await act(async () => {
			resolveCreate?.({
				ok: true,
				status: 201,
				json: async () => ({ id: "new-1", number: 7, rank: "0|Zz" }),
			});
		});
		await waitFor(() => expect(screen.getByText("Created live title")).toBeTruthy());

		// Someone else's new issue in the same project is still delivered.
		act(() => {
			ws.receive({
				type: "issue.created",
				projectId: "p1",
				data: { id: "new-2", number: 8, title: "Someone else's issue", status: "todo" },
			});
		});
		expect(onEvent).toHaveBeenCalledTimes(1);
		off();
	});
});
