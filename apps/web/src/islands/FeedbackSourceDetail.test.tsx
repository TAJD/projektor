import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetProjectStoreForTests, currentProject, projectReady } from "../lib/project-context";
import FeedbackSourceDetail from "./FeedbackSourceDetail";

const SOURCE_A = {
	id: "s1",
	name: "Onboarding survey",
	description: null,
	isActive: true,
	allowedOrigins: null,
	tokenPreview: "fbk_…a1b2",
	createdAt: 1000,
	revokedAt: null,
};

const SOURCE_B = {
	id: "s2",
	name: "Widget",
	description: null,
	isActive: true,
	allowedOrigins: null,
	tokenPreview: null,
	createdAt: 900,
	revokedAt: null,
};

function stubFetch(sources = [SOURCE_A, SOURCE_B], sourceProjectId = "p1", role = "owner") {
	let rotated = false;
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (/\/api\/workspaces\/[^/]+$/.test(u)) {
				return Promise.resolve({
					ok: true,
					json: () => Promise.resolve({ currentUserRole: role }),
				});
			}
			if (u.endsWith("/rotate")) {
				rotated = true;
				return Promise.resolve({
					ok: true,
					json: () => Promise.resolve({ token: "fbk_rotated_token_value" }),
				});
			}
			if (/\/api\/feedback-sources\/[^/]+$/.test(u)) {
				const found = sources.find((s) => s.id === u.split("/").pop());
				if (!found)
					return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
				return Promise.resolve({
					ok: true,
					json: () => Promise.resolve({ ...found, projectId: sourceProjectId }),
				});
			}
			if (u.includes("/feedback-sources")) {
				const list = rotated
					? sources.map((s) => (s.id === "s1" ? { ...s, tokenPreview: "fbk_…alue" } : s))
					: sources;
				return Promise.resolve({ ok: true, json: () => Promise.resolve(list) });
			}
			if (u.includes("/feedback/summary")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			}
			if (u.includes("/feedback")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			}
			return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
		})
	);
}

describe("FeedbackSourceDetail — a bare /feedback/<id> link (PROJ-1155)", () => {
	beforeEach(() => {
		__resetProjectStoreForTests();
		history.replaceState(null, "", "/feedback/s1");
	});

	afterEach(() => {
		__resetProjectStoreForTests();
		history.replaceState(null, "", "/");
	});

	it("puts the source's own project in the store and the URL, over a stale one", async () => {
		currentProject.value = { id: "p1", key: "PROJ", name: "Projektor", slug: null, color: null };
		projectReady.value = true;
		const projects = [
			{ id: "p1", key: "PROJ", name: "Projektor", slug: null, color: null },
			{ id: "p2", key: "ZULU", name: "Zulu", slug: null, color: null },
		];
		stubFetch(undefined, "p2");
		const sourceFetch = globalThis.fetch;
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockImplementation((url: string) =>
					String(url).endsWith("/api/projects?orderBy=recent")
						? Promise.resolve({ ok: true, json: () => Promise.resolve(projects) })
						: sourceFetch(url)
				)
		);
		render(<FeedbackSourceDetail workspaceSlug="my-ws" />);
		expect(await screen.findByRole("heading", { name: "Onboarding survey" })).toBeTruthy();
		await waitFor(() => expect(currentProject.value?.id).toBe("p2"));
		expect(new URLSearchParams(window.location.search).get("projectId")).toBe("p2");
	});
});

describe("FeedbackSourceDetail", () => {
	it("renders the source name, status, and a source-switch dropdown", async () => {
		stubFetch();
		render(<FeedbackSourceDetail workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		expect(await screen.findByRole("heading", { name: "Onboarding survey" })).toBeTruthy();
		expect(screen.getByText("Active")).toBeTruthy();
		expect(screen.getByRole("combobox", { name: /Switch feedback source/i })).toBeTruthy();
	});

	it("defaults to the Items tab and shows a tablist with three tabs", async () => {
		stubFetch();
		render(<FeedbackSourceDetail workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		await screen.findByRole("heading", { name: "Onboarding survey" });
		expect(screen.getByRole("tab", { name: "Items", selected: true })).toBeTruthy();
		expect(screen.getByRole("tab", { name: "Summary" })).toBeTruthy();
		expect(await screen.findByRole("tab", { name: "Settings" })).toBeTruthy();
	});

	it("hides the Settings tab from a non-admin", async () => {
		stubFetch([SOURCE_A, SOURCE_B], "p1", "member");
		render(<FeedbackSourceDetail workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		await screen.findByRole("heading", { name: "Onboarding survey" });
		await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
		expect(screen.queryByRole("tab", { name: "Settings" })).toBeNull();
	});

	it("switching to the Settings tab renders token/status controls", async () => {
		stubFetch();
		render(<FeedbackSourceDetail workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		await screen.findByRole("heading", { name: "Onboarding survey" });
		fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
		expect(await screen.findByText("fbk_…a1b2")).toBeTruthy();
	});

	it("keeps a rotated token on screen through the sources refetch", async () => {
		stubFetch();
		render(<FeedbackSourceDetail workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
		fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
		fireEvent.click(await screen.findByRole("button", { name: "Rotate token…" }));
		fireEvent.click(screen.getByRole("button", { name: "Rotate token" }));
		expect(await screen.findByText("fbk_…alue")).toBeTruthy();
		expect(screen.getByText("fbk_rotated_token_value")).toBeTruthy();
	});

	it("shows a not-found state for an unknown sourceId", async () => {
		stubFetch();
		render(<FeedbackSourceDetail workspaceSlug="my-ws" projectId="p1" sourceId="does-not-exist" />);
		expect(await screen.findByText(/Feedback source not found/i)).toBeTruthy();
	});

	it("resolves sourceId from ?sourceId= when not passed as a prop (static /feedback/view page)", async () => {
		stubFetch();
		const originalPath = window.location.pathname;
		const originalSearch = window.location.search;
		window.history.pushState({}, "", "/feedback/view?sourceId=s2");
		try {
			render(<FeedbackSourceDetail workspaceSlug="my-ws" projectId="p1" />);
			expect(await screen.findByRole("heading", { name: "Widget" })).toBeTruthy();
		} finally {
			window.history.pushState({}, "", originalPath + originalSearch);
		}
	});

	it("resolves sourceId from the pathname when not passed as a prop (SPA-fallback serving)", async () => {
		stubFetch();
		const originalPath = window.location.pathname;
		window.history.pushState({}, "", "/feedback/s2");
		try {
			render(<FeedbackSourceDetail workspaceSlug="my-ws" projectId="p1" />);
			expect(await screen.findByRole("heading", { name: "Widget" })).toBeTruthy();
		} finally {
			window.history.pushState({}, "", originalPath);
		}
	});

	it("resolves projectId via GET /api/feedback-sources/:sourceId when no projectId prop is present", async () => {
		stubFetch();
		const originalPath = window.location.pathname;
		window.history.pushState({}, "", "/feedback/s1");
		try {
			render(<FeedbackSourceDetail workspaceSlug="my-ws" />);
			expect(await screen.findByRole("heading", { name: "Onboarding survey" })).toBeTruthy();
		} finally {
			window.history.pushState({}, "", originalPath);
		}
	});

	it("does not write projektor-last-project-id, and resolving a source in project p2 doesn't affect a page reading it", async () => {
		localStorage.setItem("projektor-last-project-id", "p1");
		stubFetch([SOURCE_A], "p2");
		const originalPath = window.location.pathname;
		window.history.pushState({}, "", "/feedback/s1");
		try {
			render(<FeedbackSourceDetail workspaceSlug="my-ws" />);
			await screen.findByRole("heading", { name: "Onboarding survey" });
			expect(localStorage.getItem("projektor-last-project-id")).toBe("p1");
		} finally {
			window.history.pushState({}, "", originalPath);
		}
	});

	it("switching sources via the dropdown navigates to the new source's detail page", async () => {
		stubFetch();
		const originalLocation = window.location;
		Object.defineProperty(window, "location", {
			value: { ...originalLocation, href: "" },
			writable: true,
		});
		try {
			render(<FeedbackSourceDetail workspaceSlug="my-ws" projectId="p1" sourceId="s1" />);
			await screen.findByRole("heading", { name: "Onboarding survey" });
			fireEvent.click(screen.getByRole("combobox", { name: /Switch feedback source/i }));
			fireEvent.click(screen.getByRole("option", { name: "Widget" }));
			await waitFor(() => expect(window.location.href).toContain("/feedback/s2"));
		} finally {
			Object.defineProperty(window, "location", { value: originalLocation, writable: true });
		}
	});
});
