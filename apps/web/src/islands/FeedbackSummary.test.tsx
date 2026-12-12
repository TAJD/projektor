import { act, render, screen, waitFor } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import FeedbackSummary from "./FeedbackSummary";

const SUMMARY = [
	{
		sourceId: "s1",
		sourceName: "Onboarding survey",
		totalCount: 3,
		versions: [
			{
				appVersion: "v1.1.0",
				totalCount: 2,
				withCommentCount: 1,
				thumbsUpPct: null,
				avgFiveStar: 4.5,
				lastSeenAt: 200,
			},
			{
				appVersion: null,
				totalCount: 1,
				withCommentCount: 0,
				thumbsUpPct: 100,
				avgFiveStar: null,
				lastSeenAt: 100,
			},
		],
	},
	{
		sourceId: "s2",
		sourceName: "Other source",
		totalCount: 99,
		versions: [
			{
				appVersion: "v9",
				totalCount: 99,
				withCommentCount: 0,
				thumbsUpPct: null,
				avgFiveStar: null,
				lastSeenAt: 999,
			},
		],
	},
];

function stubFetch(data: unknown = SUMMARY) {
	const fetchMock = vi
		.fn()
		.mockImplementation(() => Promise.resolve({ ok: true, json: () => Promise.resolve(data) }));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

describe("FeedbackSummary", () => {
	it("ignores a slower response for a previous project that resolves after the newer one", async () => {
		const first = deferred<unknown>();
		const second = deferred<unknown>();
		const pending = [first, second];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation(() => {
				const next = pending.shift() as ReturnType<typeof deferred<unknown>>;
				return next.promise.then((data) => ({ ok: true, json: () => Promise.resolve(data) }));
			})
		);
		const { rerender } = render(
			<FeedbackSummary workspaceSlug="my-ws" projectId="p1" sourceId="s1" />
		);
		await waitFor(() => expect(pending).toHaveLength(1));
		rerender(<FeedbackSummary workspaceSlug="my-ws" projectId="p2" sourceId="s1" />);
		await waitFor(() => expect(pending).toHaveLength(0));
		second.resolve([{ ...SUMMARY[0], totalCount: 7 }]);
		expect(await screen.findByText(/7 total/i)).toBeTruthy();
		await act(async () => {
			first.resolve(SUMMARY);
			for (let i = 0; i < 10; i++) await Promise.resolve();
		});
		expect(screen.queryByText(/3 total/i)).toBeNull();
		expect(screen.getByText(/7 total/i)).toBeTruthy();
	});

	it("renders only the requested source's total count, ignoring other sources", async () => {
		stubFetch();
		render(<FeedbackSummary workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		expect(await screen.findByText(/3 total/i)).toBeTruthy();
		expect(screen.queryByText(/99 total/i)).toBeNull();
	});

	it("renders avg star rating and comment count for a version", async () => {
		stubFetch();
		render(<FeedbackSummary workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		await screen.findByText(/3 total/i);
		expect(screen.getByText(/v1\.1\.0/)).toBeTruthy();
		expect(screen.getByText(/4\.5★ avg/)).toBeTruthy();
		expect(screen.getByText(/1 with comments/)).toBeTruthy();
	});

	it("renders thumbs-up % and falls back to 'Unknown version' for a null appVersion", async () => {
		stubFetch();
		render(<FeedbackSummary workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		await screen.findByText(/3 total/i);
		expect(screen.getByText(/Unknown version/i)).toBeTruthy();
		expect(screen.getByText(/👍 100%/)).toBeTruthy();
	});

	it("hides the comment-count badge when a version has no written feedback", async () => {
		stubFetch();
		render(<FeedbackSummary workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		await screen.findByText("Unknown version");
		expect(screen.queryByText(/0 with comments/)).toBeNull();
	});

	it("shows an empty state when the source has no summary entry", async () => {
		stubFetch([]);
		render(<FeedbackSummary workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		expect(await screen.findByText(/No feedback yet/i)).toBeTruthy();
	});
});
