import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetApiFetchStateForTests } from "../../utils/api-client";
import WikiPage from "../WikiPage";

// PROJ-1334: who can see an edit, and when.

vi.mock("./ContentEditor", () => ({
	ContentEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
		<textarea
			aria-label="text"
			value={value}
			onInput={(e) => onChange((e.target as HTMLTextAreaElement).value)}
		/>
	),
}));

interface Sent {
	content: string;
	title?: string;
	baseRevisionId?: string | null;
	merge?: boolean;
	keepalive?: boolean;
}

/** One page on a server that checks the revision, as the real one does. */
function server(status: string | null = null) {
	let revision = 1;
	const page = {
		id: "w1",
		slug: "my-page",
		title: "My Page",
		content: "Old.",
		revisionId: "r1",
		parent_id: null,
		updated_at: 1000,
		type: null,
		tags: [],
		status,
		verified_at: null,
		verified_by: null,
		owners: [],
		verify_interval: null,
		freshness: null,
	};
	const state = {
		page,
		draft: null as Record<string, unknown> | null,
		published: [] as Sent[],
		drafts: [] as string[],
		/** What every write meets: an HTTP status, no connection, or a lost answer. */
		fail: null as number | "offline" | "answerLost" | null,
		clash: false,
		save(content: string) {
			Object.assign(page, { content, revisionId: `r${++revision}` });
		},
	};
	const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init: RequestInit = {}) => {
			const { method = "GET" } = init;
			if (url.includes("/revisions") || url.includes("/tree")) return json([]);
			if (url.startsWith("/api/wiki/other"))
				return json({ ...page, id: "w2", slug: "other", title: "Other", content: "Other." });
			if (!url.startsWith("/api/wiki/my-page")) return json(url.includes("/auth/") ? {} : []);
			if (state.fail === "offline") throw new TypeError("Failed to fetch");
			if (method !== "GET" && typeof state.fail === "number")
				return { ok: false, status: state.fail, json: async () => ({ error: "No." }) };
			const body = init.body ? JSON.parse(init.body as string) : null;
			if (url.endsWith("/draft")) {
				if (method === "DELETE") state.draft = null;
				if (method !== "PUT") return json(state.draft);
				state.draft = { ...body, updatedAt: 2000 };
				state.drafts.push(body.content);
				return json({ ok: true });
			}
			if (method === "GET") return json({ ...page });
			state.published.push({ ...body, ...(init.keepalive ? { keepalive: true } : {}) });
			if (body.baseRevisionId !== page.revisionId && (state.clash || !body.merge))
				return { ok: false, status: 409, json: async () => ({ error: "Conflict" }) };
			state.save(body.content);
			if (body.title) page.title = body.title;
			if (state.draft?.content === body.content) state.draft = null;
			if (state.fail === "answerLost") throw new TypeError("Failed to fetch");
			return json({ ok: true, revisionId: page.revisionId });
		})
	);
	return state;
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const press = async (name: string) => {
	fireEvent.click(screen.getByRole("button", { name }));
	await wait(50);
};
const type = async (value: string) => {
	fireEvent.input(screen.getByLabelText("text"), { target: { value } });
	await wait(50);
};
const shown = () => document.getElementById("wiki-save-status")?.firstChild?.textContent;
const DRAFT = "Saved as a draft. Others see it when you pause or finish.";

async function open() {
	render(<WikiPage slug="my-page" />);
	await wait(50);
	await press("Edit");
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	__resetApiFetchStateForTests();
	history.replaceState(null, "", "/wiki/my-page");
	vi.useFakeTimers();
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("a page that isn't marked current", () => {
	it("publishes once, 30 seconds after the last change", async () => {
		const s = server();
		await open();
		expect(shown()).toBe("Visible to others");
		await type("New");
		expect(shown()).toBe("Saving…");
		await wait(1100);
		expect(shown()).toBe(DRAFT);
		await wait(25_000);
		await type("New text.");
		await wait(25_000);
		expect(s.published).toEqual([]);
		await wait(6000);
		expect(s.published).toEqual([{ content: "New text.", baseRevisionId: "r1" }]);
		expect(shown()).toBe("Visible to others");
		expect(s.draft).toBeNull();

		await press("Done");
		expect(s.published).toHaveLength(1);
		expect(screen.queryByLabelText("text")).toBeNull();
	});

	it("continues from its own publish, even if typing went on meanwhile", async () => {
		const s = server();
		await open();
		await type("One.");
		await wait(31_000);
		await type("Two.");
		await wait(31_000);
		await type("Three.");
		await press("Done");
		expect(s.published.map((p) => [p.content, p.baseRevisionId])).toEqual([
			["One.", "r1"],
			["Two.", "r2"],
			["Three.", "r3"],
		]);
	});

	it("leaves the text alone when someone else changed the page, and combines on Done", async () => {
		const s = server();
		await open();
		await type("Mine.");
		s.save("Theirs.");
		await wait(31_000);
		expect(shown()).toMatch(/Someone else has changed this page too/);
		expect(screen.getByLabelText<HTMLTextAreaElement>("text").value).toBe("Mine.");
		await type("Mine, longer.");
		await wait(60_000);
		expect(s.published).toHaveLength(1);
		expect(s.draft).toMatchObject({ content: "Mine, longer.", baseRevisionId: "r1" });

		await press("Done");
		expect(s.published[1]).toEqual({
			content: "Mine, longer.",
			baseRevisionId: "r1",
			merge: true,
		});
	});

	it("says why it couldn't publish, and tries again after a change", async () => {
		const s = server();
		await open();
		await type("---\nstatus: nonsense\n---\n");
		await wait(2000);
		s.fail = 400;
		await wait(30_000);
		expect(shown()).toBe("Kept as a draft, but it couldn't be shown to others: No.");
		s.fail = null;
		await type("Fine.");
		await wait(32_000);
		expect(s.page.content).toBe("Fine.");
		expect(shown()).toBe("Visible to others");
	});

	it("publishes on going to another page", async () => {
		const s = server();
		await open();
		await type("Left.");
		history.pushState(null, "", "/wiki/other");
		window.dispatchEvent(new PopStateEvent("popstate"));
		await wait(50);
		expect(s.drafts).toEqual(["Left."]);
		expect(s.published).toEqual([{ content: "Left.", baseRevisionId: "r1", merge: true }]);
		expect(s.draft).toBeNull();
		expect(localStorage.getItem("projektor:draft:-:wiki:w1:edit")).toBeNull();
	});

	it("keeps the draft and says so if leaving clashes with someone else's change", async () => {
		const s = server();
		s.clash = true;
		await open();
		await type("Left.");
		s.save("Theirs.");
		history.pushState(null, "", "/wiki/other");
		window.dispatchEvent(new PopStateEvent("popstate"));
		await wait(50);
		expect(s.draft).toMatchObject({ content: "Left." });
		expect(screen.getByText(/can't see your last changes to "My Page"/)).toBeTruthy();
	});

	it("publishes as the tab closes, and doesn't publish again if it comes back", async () => {
		const s = server();
		await open();
		await type("Closed.");
		window.dispatchEvent(new Event("pagehide"));
		await wait(50);
		const sent = { content: "Closed.", baseRevisionId: "r1", merge: true, keepalive: true };
		expect(s.published).toEqual([sent]);
		await wait(40_000);
		expect(s.published).toEqual([sent]);
		expect(shown()).toBe("Visible to others");
	});

	it("doesn't publish twice when the answer was lost", async () => {
		const s = server();
		await open();
		await type("Once.");
		await wait(2000);
		s.fail = "answerLost";
		await wait(30_000);
		expect(shown()).toMatch(/No connection/);
		s.fail = null;
		await wait(60_000);
		expect(s.published).toHaveLength(1);
		expect(shown()).toBe("Visible to others");
	});

	it("goes back to what others see on Discard changes", async () => {
		const s = server();
		await open();
		expect(screen.getByRole("button", { name: "Discard changes" })).toHaveProperty(
			"disabled",
			true
		);
		await type("Unwanted.");
		await wait(2000);
		await press("Discard changes");
		// Thinking it over doesn't publish it.
		await wait(40_000);
		await press("Discard");
		await wait(40_000);
		expect(s.published).toEqual([]);
		expect(s.draft).toBeNull();
		expect(screen.queryByLabelText("text")).toBeNull();
		await press("Edit");
		expect(screen.queryByText(/Restore unsaved draft/)).toBeNull();
	});
});

describe("a page marked current", () => {
	it("changes for others only on Publish", async () => {
		const s = server("current");
		await open();
		expect(screen.getByRole("button", { name: "Publish" })).toHaveProperty("disabled", true);
		await type("Better.");
		await wait(120_000);
		expect(shown()).toBe("Saved as a draft. Others see it when you choose Publish.");
		window.dispatchEvent(new Event("pagehide"));
		await press("Close");
		await wait(40_000);
		expect(s.published).toEqual([]);
		expect(s.draft).toMatchObject({ content: "Better." });

		await press("Edit");
		await press("Restore");
		await press("Publish");
		expect(s.published).toEqual([{ content: "Better.", baseRevisionId: "r1", merge: true }]);
	});
});

describe("when the server can't be reached", () => {
	it.each([
		["offline" as const, /No connection/],
		[401, /You're signed out/],
	])("keeps the text in this browser (%s), and saves it once it can", async (fail, message) => {
		const s = server();
		await open();
		s.fail = fail;
		await type("Kept.");
		await wait(1100);
		expect(shown()).toMatch(message);
		s.fail = null;
		await wait(16_000);
		expect(s.drafts).toEqual(["Kept."]);
		expect(shown()).toBe(DRAFT);
		await wait(31_000);
		expect(s.page.content).toBe("Kept.");
	});

	it("offers the kept text the next time the page is edited here", async () => {
		const s = server();
		await open();
		s.fail = "offline";
		await type("Kept.");
		await wait(1100);
		cleanup();
		await wait(50);
		s.fail = null;
		await open();
		await press("Restore");
		expect(screen.getByLabelText<HTMLTextAreaElement>("text").value).toBe("Kept.");
		await press("Done");
		expect(s.page.content).toBe("Kept.");
	});

	it("stores the draft at once when a phone puts the tab in the background", async () => {
		const s = server();
		await open();
		await type("Half a");
		vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
		document.dispatchEvent(new Event("visibilitychange"));
		await wait(0);
		expect(s.drafts).toEqual(["Half a"]);
		vi.restoreAllMocks();
	});
});
