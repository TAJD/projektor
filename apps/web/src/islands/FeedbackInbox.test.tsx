import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import FeedbackInbox from "./FeedbackInbox";

const ACTIVE_SOURCE = {
	id: "s1",
	name: "Onboarding survey",
	description: "post-signup",
	isActive: true,
	allowedOrigins: null,
	tokenPreview: "fbk_…a1b2",
	createdAt: 1000,
	revokedAt: null,
};

const REVOKED_SOURCE = {
	id: "s2",
	name: "Old widget",
	description: null,
	isActive: true,
	allowedOrigins: null,
	tokenPreview: null,
	createdAt: 900,
	revokedAt: 2000,
};

const SUMMARY = [
	{
		sourceId: "s1",
		sourceName: "Onboarding survey",
		totalCount: 5,
		newCount: 2,
		versions: [
			{
				appVersion: "v1",
				totalCount: 5,
				withCommentCount: 1,
				thumbsUpPct: 80,
				avgFiveStar: null,
				lastSeenAt: 5000,
			},
		],
	},
];

const ITEM = {
	id: "f1",
	sourceId: "s1",
	sourceName: "Onboarding survey",
	rating: 1,
	ratingScale: "thumbs",
	body: "Loved the setup",
	submitterLabel: null,
	sourceUrl: null,
	appVersion: "2.1.0",
	status: "new",
	linkedIssueId: null,
	linkedIssueRef: null,
	createdAt: 4000,
};

interface StubOpts {
	sources?: unknown[];
	summary?: unknown[];
	items?: unknown[];
	role?: string;
}

function stubFetch({
	sources = [ACTIVE_SOURCE, REVOKED_SOURCE],
	summary = SUMMARY,
	items = [ITEM],
	role = "owner",
}: StubOpts = {}) {
	const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
		const u = String(url);
		const ok = (data: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
		if (/\/api\/workspaces\/[^/]+$/.test(u)) return ok({ currentUserRole: role });
		if (opts?.method === "POST" && u.includes("/feedback-sources")) {
			return ok({ id: "s3", token: "raw-token-value" });
		}
		if (u.includes("/feedback/summary")) return ok(summary);
		if (u.includes("/feedback-sources")) return ok(sources);
		if (u.includes("/feedback")) return ok(items);
		return ok([]);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

function sourcesSection() {
	return within(screen.getByRole("heading", { name: "Sources" }).parentElement as HTMLElement);
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

describe("FeedbackInbox", () => {
	it("ignores a slower sources response for a previous project that resolves after the newer one", async () => {
		const slowAlpha = deferred<unknown>();
		const respond = (data: unknown) => ({ ok: true, json: () => Promise.resolve(data) });
		const fetchMock = vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (u.includes("/api/projects/p1/feedback-sources")) {
				return slowAlpha.promise.then(respond);
			}
			if (u.includes("/api/projects/p2/feedback-sources")) {
				return Promise.resolve(respond([{ ...ACTIVE_SOURCE, id: "s9", name: "Beta source" }]));
			}
			if (/\/api\/workspaces\/[^/]+$/.test(u)) return Promise.resolve(respond({}));
			if (u.includes("/feedback/summary")) return Promise.resolve(respond([]));
			return Promise.resolve(respond([]));
		});
		vi.stubGlobal("fetch", fetchMock);
		const { rerender } = render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		await waitFor(() =>
			expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/p1/feedback-sources"))).toBe(
				true
			)
		);
		rerender(<FeedbackInbox workspaceSlug="my-ws" projectId="p2" />);
		expect((await screen.findAllByText("Beta source")).length).toBeGreaterThan(0);
		await act(async () => {
			slowAlpha.resolve([{ ...ACTIVE_SOURCE, id: "s8", name: "Alpha source" }]);
			for (let i = 0; i < 10; i++) await Promise.resolve();
		});
		expect(screen.queryByText("Alpha source")).toBeNull();
		expect(screen.getAllByText("Beta source").length).toBeGreaterThan(0);
	});

	it("opens on the project-wide inbox, filtered to new items", async () => {
		const fetchMock = stubFetch();
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		expect((await screen.findAllByText("Loved the setup")).length).toBeGreaterThan(0);
		const listCall = fetchMock.mock.calls
			.map((c) => String(c[0]))
			.find((u) => /\/api\/projects\/p1\/feedback\?/.test(u));
		expect(listCall).toContain("status=new");
		expect(listCall).not.toContain("sourceId=");
		expect(screen.getAllByText(/Onboarding survey/).length).toBeGreaterThan(0);
	});

	it("filters the inbox by source when the project has several", async () => {
		const fetchMock = stubFetch();
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		await screen.findAllByText("Loved the setup");
		fireEvent.click(screen.getByRole("combobox", { name: "Source" }));
		fireEvent.click(screen.getByRole("option", { name: "Old widget" }));
		await waitFor(() =>
			expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("sourceId=s2"))).toBe(true)
		);
	});

	it("renders a card per source with its new and total counts", async () => {
		stubFetch();
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		await screen.findByRole("heading", { name: "Sources" });
		expect(sourcesSection().getByText("2 new")).toBeTruthy();
		expect(sourcesSection().getByText(/5 total/)).toBeTruthy();
		expect(sourcesSection().getByText("No feedback yet")).toBeTruthy();
		expect(sourcesSection().getByText("Revoked")).toBeTruthy();
	});

	it("links each card to its detail page", async () => {
		stubFetch();
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		await screen.findByRole("heading", { name: "Sources" });
		const link = sourcesSection().getByText("Onboarding survey").closest("a");
		expect(link?.getAttribute("href")).toBe("/feedback/s1");
	});

	it("offers New source to an admin only", async () => {
		stubFetch();
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		expect(await screen.findByRole("button", { name: /New source/i })).toBeTruthy();
	});

	it("shows a member the inbox and sources but no New source card", async () => {
		stubFetch({ role: "member" });
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		expect(await screen.findByText(/owners and admins create and configure sources/)).toBeTruthy();
		expect(screen.queryByRole("button", { name: /New source/i })).toBeNull();
		expect((await screen.findAllByText("Loved the setup")).length).toBeGreaterThan(0);
	});

	it("explains feedback sources when the project has none", async () => {
		stubFetch({ sources: [], summary: [] });
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		expect(await screen.findByText("Collect feedback from your users")).toBeTruthy();
		expect(await screen.findByRole("button", { name: "New source" })).toBeTruthy();
	});

	it("tells a member with no sources who can create one", async () => {
		stubFetch({ sources: [], summary: [], role: "viewer" });
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		expect(await screen.findByText(/Ask a workspace owner or admin/)).toBeTruthy();
	});

	it("keeps the New source modal (and its one-time token) mounted through the post-create refetch", async () => {
		stubFetch({ sources: [], summary: [] });
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		fireEvent.click(await screen.findByRole("button", { name: "New source" }));

		stubFetch({ sources: [ACTIVE_SOURCE], summary: [] });
		fireEvent.input(screen.getByLabelText("Name *"), { target: { value: "New source" } });
		fireEvent.click(screen.getByRole("button", { name: "Create source" }));

		expect(await screen.findByText("raw-token-value")).toBeTruthy();
		await screen.findByRole("heading", { name: "Sources" });
		expect(screen.getByText("raw-token-value")).toBeTruthy();
	});

	it("refreshes the source counts after triaging from the inbox", async () => {
		const fetchMock = stubFetch();
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		await screen.findAllByText("Loved the setup");
		const summaryCalls = () =>
			fetchMock.mock.calls.filter((c) => String(c[0]).includes("/feedback/summary")).length;
		const before = summaryCalls();
		fireEvent.click(
			within(screen.getByRole("table")).getByRole("button", { name: "Mark reviewed" })
		);
		await waitFor(() => expect(summaryCalls()).toBeGreaterThan(before));
	});

	it("shows an error when loading fails", async () => {
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockImplementation(() =>
					Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) })
				)
		);
		render(<FeedbackInbox workspaceSlug="my-ws" projectId="p1" />);
		expect(await screen.findByText(/Failed to load feedback/i)).toBeTruthy();
	});
});

describe("FeedbackInbox — global mode (no projectId prop, no URL hint)", () => {
	const WORKSPACE_SOURCE_A = {
		...ACTIVE_SOURCE,
		projectId: "p1",
		projectName: "Projektor",
		totalCount: 5,
		lastSeenAt: 5000,
	};
	const WORKSPACE_SOURCE_B = {
		...REVOKED_SOURCE,
		projectId: "p2",
		projectName: "Other",
		totalCount: 0,
		lastSeenAt: 0,
	};

	function stubGlobalFetch(
		rows: unknown[] = [WORKSPACE_SOURCE_A, WORKSPACE_SOURCE_B],
		role = "owner",
		projects = [
			{ id: "p1", name: "Projektor" },
			{ id: "p2", name: "Other" },
		]
	) {
		const calledUrls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				calledUrls.push(u);
				const ok = (data: unknown) =>
					Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
				if (/\/api\/workspaces\/[^/]+$/.test(u)) return ok({ currentUserRole: role });
				if (u.endsWith("/api/feedback-sources")) return ok(rows);
				if (u.includes("/api/projects")) return ok(projects);
				return ok([]);
			})
		);
		return calledUrls;
	}

	it("lists sources from every project, grouped under project headings", async () => {
		const calledUrls = stubGlobalFetch();
		render(<FeedbackInbox workspaceSlug="my-ws" />);
		expect(await screen.findByText("Onboarding survey")).toBeTruthy();
		expect(screen.getByText("Old widget")).toBeTruthy();
		expect(screen.getByText("Projektor")).toBeTruthy();
		expect(screen.getByText("Other")).toBeTruthy();
		expect(screen.getByText("5 total")).toBeTruthy();
		expect(calledUrls.some((u) => u.includes("/feedback/summary"))).toBe(false);
		expect(calledUrls.some((u) => u.endsWith("/api/feedback-sources"))).toBe(true);
	});

	it("links each card to its source with the source's project as ?projectId=", async () => {
		stubGlobalFetch();
		render(<FeedbackInbox workspaceSlug="my-ws" />);
		const a = (await screen.findByText("Onboarding survey")).closest("a");
		const b = screen.getByText("Old widget").closest("a");
		expect(a?.getAttribute("href")).toBe(`/feedback/${WORKSPACE_SOURCE_A.id}?projectId=p1`);
		expect(b?.getAttribute("href")).toBe(`/feedback/${WORKSPACE_SOURCE_B.id}?projectId=p2`);
	});

	it("gives two projects that share a name their own sections", async () => {
		stubGlobalFetch(
			[
				{ ...WORKSPACE_SOURCE_A, projectName: "Twin" },
				{ ...WORKSPACE_SOURCE_B, projectName: "Twin" },
			],
			"owner",
			[
				{ id: "p1", name: "Twin" },
				{ id: "p2", name: "Twin" },
			]
		);
		render(<FeedbackInbox workspaceSlug="my-ws" />);
		await screen.findByText("Onboarding survey");
		const headings = screen.getAllByRole("heading", { level: 2 });
		expect(headings).toHaveLength(2);
		for (const heading of headings) {
			expect(heading.textContent).toContain("Twin");
			expect(heading.textContent).toContain("1 source");
		}
	});

	it("offers admins a project picker in the New source modal", async () => {
		stubGlobalFetch();
		render(<FeedbackInbox workspaceSlug="my-ws" />);
		await screen.findByText("Onboarding survey");
		fireEvent.click(await screen.findByRole("button", { name: /New source/i }));
		expect(await screen.findByRole("dialog", { name: /New feedback source/i })).toBeTruthy();
		expect(screen.getByLabelText("Select project")).toBeTruthy();
	});

	it("shows no New source control to a member", async () => {
		stubGlobalFetch(undefined, "member");
		render(<FeedbackInbox workspaceSlug="my-ws" />);
		await screen.findByText("Onboarding survey");
		await waitFor(() => expect(screen.queryByRole("button", { name: /New source/i })).toBeNull());
	});
});
