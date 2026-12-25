import { fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import RequestAccessPanel from "./RequestAccessPanel";

function respond(body: unknown, status = 200) {
	return Promise.resolve({
		ok: status >= 200 && status < 300,
		status,
		json: () => Promise.resolve(body),
	});
}

const PENDING_RESPONSE = {
	id: "req-1",
	workspaceId: "ws-1",
	workspaceSlug: "team-a",
	userId: "u-1",
	status: "pending",
	message: "Please let me in",
	createdAt: 1_700_000_000,
};

interface FetchStubOptions {
	post?: unknown;
	postStatus?: number;
	mine?: unknown;
	mineStatus?: number;
	mineError?: boolean;
}

function stubFetch(options: FetchStubOptions = {}) {
	const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
		const u = String(url);
		if ((init?.method ?? "GET") === "GET" && u.startsWith("/api/access-requests/mine")) {
			if (options.mineError) return Promise.reject(new Error("network unavailable"));
			return respond(options.mine ?? { request: null }, options.mineStatus ?? 200);
		}
		return respond(options.post, options.postStatus ?? 200);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

async function fillAndSubmit(slug: string, note?: string): Promise<void> {
	const slugInput = screen.getByLabelText(/^Workspace slug/i);
	fireEvent.input(slugInput, { target: { value: slug } });
	if (note !== undefined) {
		fireEvent.input(screen.getByLabelText(/Note for the owner/i), { target: { value: note } });
	}
	fireEvent.click(screen.getByRole("button", { name: /^Request access$/i }));
}

describe("RequestAccessPanel", () => {
	it("submits the workspace slug and note, then shows a pending state without a duplicate form", async () => {
		const fetchMock = stubFetch({ post: PENDING_RESPONSE });
		render(<RequestAccessPanel workspaceSlug="team-a" />);
		expect((screen.getByLabelText(/^Workspace slug/i) as HTMLInputElement).value).toBe("team-a");

		await fillAndSubmit("team-a", "Please let me in");

		expect(await screen.findByText(/Access request sent/i)).toBeTruthy();
		expect(screen.getByText(/Your note: Please let me in/i)).toBeTruthy();
		expect(screen.queryByRole("button", { name: /^Request access$/i })).toBeNull();

		const postCall = fetchMock.mock.calls.find(
			([, init]) => (init as RequestInit | undefined)?.method === "POST"
		) as [string, RequestInit] | undefined;
		expect(postCall).toBeTruthy();
		expect(postCall?.[0]).toBe("/api/access-requests");
		expect(JSON.parse(String(postCall?.[1].body))).toEqual({
			workspaceSlug: "team-a",
			message: "Please let me in",
		});
	});

	it("restores an existing pending request on first load", async () => {
		const fetchMock = stubFetch({ mine: { request: PENDING_RESPONSE } });
		render(<RequestAccessPanel workspaceSlug="team-a" />);

		expect(await screen.findByRole("heading", { name: "Access request sent" })).toBeTruthy();
		expect(screen.getByText(/Your note: Please let me in/i)).toBeTruthy();
		expect(screen.queryByRole("button", { name: /^Request access$/i })).toBeNull();

		const getCall = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(getCall[0]).toBe("/api/access-requests/mine?workspaceSlug=team-a");
		expect(getCall[1].method).toBe("GET");
		expect(
			fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "POST")
		).toBe(false);
	});

	it.each([
		["401", { mineStatus: 401 }],
		["server error", { mineStatus: 500 }],
		["network failure", { mineError: true }],
	] as const)(
		"keeps the form usable when the pending lookup fails (%s)",
		async (_label, lookup) => {
			stubFetch({ ...lookup, post: PENDING_RESPONSE });
			render(<RequestAccessPanel workspaceSlug="team-a" />);

			expect((screen.getByLabelText(/^Workspace slug/i) as HTMLInputElement).value).toBe("team-a");
			expect(screen.getByRole("button", { name: /^Request access$/i })).toBeTruthy();

			await fillAndSubmit("team-a", "Please let me in");

			expect(await screen.findByText(/Access request sent/i)).toBeTruthy();
		}
	);

	it("validates the workspace slug before posting", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		render(<RequestAccessPanel />);

		fireEvent.click(screen.getByRole("button", { name: /^Request access$/i }));
		expect((await screen.findByRole("alert")).textContent).toMatch(/Enter the workspace slug/i);

		fireEvent.input(screen.getByLabelText(/^Workspace slug/i), {
			target: { value: "Not A Slug" },
		});
		fireEvent.click(screen.getByRole("button", { name: /^Request access$/i }));
		expect((await screen.findByRole("alert")).textContent).toMatch(/Use 2–50 lowercase letters/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("treats a duplicate request 409 as already pending", async () => {
		stubFetch({ post: { error: "Access request already pending" }, postStatus: 409 });
		render(<RequestAccessPanel />);
		await fillAndSubmit("team-a");

		expect(await screen.findByText(/Access request already pending/i)).toBeTruthy();
		expect(screen.getByRole("status").textContent).toMatch(/You already asked to join team-a/i);
		expect(screen.queryByText(/You already have a pending request/i)).toBeNull();
	});

	it("shows cooldown details from a rejected request clearly", async () => {
		stubFetch({
			post: {
				error: "Access request was rejected recently; try again after 2026-12-25T12:00:00.000Z",
				retryAt: 1_798_200_000,
				retryAfterSeconds: 86_400,
			},
			postStatus: 409,
		});
		render(<RequestAccessPanel />);
		await fillAndSubmit("team-a");

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toMatch(/recently rejected your request/i);
		expect(alert.textContent).toMatch(/request access again after/i);
		// The form stays available so the requester can try another workspace.
		expect(screen.getByRole("button", { name: /^Request access$/i })).toBeTruthy();
	});

	it("surfaces an already-member conflict", async () => {
		stubFetch({ post: { error: "Already a member of this workspace" }, postStatus: 409 });
		render(<RequestAccessPanel />);
		await fillAndSubmit("team-a");

		expect(await screen.findByText(/already a member of this workspace/i)).toBeTruthy();
	});

	it("surfaces a missing workspace", async () => {
		stubFetch({ post: { error: "Workspace not found" }, postStatus: 404 });
		render(<RequestAccessPanel />);
		await fillAndSubmit("unknown-ws");

		expect(await screen.findByText(/No workspace found for "unknown-ws"/i)).toBeTruthy();
	});

	it("allows requesting a different workspace after a submission", async () => {
		stubFetch({ post: PENDING_RESPONSE });
		render(<RequestAccessPanel />);
		await fillAndSubmit("team-a");
		await screen.findByText(/Access request sent/i);

		fireEvent.click(screen.getByRole("button", { name: /Request a different workspace/i }));
		expect((screen.getByLabelText(/^Workspace slug/i) as HTMLInputElement).value).toBe("");
		expect(screen.getByRole("button", { name: /^Request access$/i })).toBeTruthy();
	});
});
