import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetApiFetchStateForTests } from "../../utils/api-client";
import { findTaskLine, setTask } from "../../utils/tasks";
import WikiPage from "../WikiPage";

// PROJ-1335: ticking a checklist while reading a page.

vi.mock("./ContentEditor", () => ({
	ContentEditor: ({ value }: { value: string }) => <textarea aria-label="text" value={value} />,
}));

vi.mock("../../utils/tasks", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/tasks")>();
	return { ...actual, findTaskLine: vi.fn(actual.findTaskLine) };
});

const CONTENT = "- [ ] Milk\n- [ ] Milk\n- [x] Eggs\n  - [ ] Brown";

interface Sent {
	baseRevisionId: string | null;
	tasks: Array<{ line: number; checked: boolean }>;
	keepalive?: boolean;
}

/** `writable` and `role` are what the API says about the person reading. */
function server({
	writable = ["p1"],
	role = "member",
	projectId = "p1" as string | null,
	content = CONTENT,
} = {}) {
	let revision = 1;
	const page = {
		id: "w1",
		slug: "my-page",
		title: "My Page",
		content,
		revisionId: "r1",
		parent_id: null,
		updated_at: 1000,
		project_id: projectId,
		tags: [],
		owners: [],
	};
	const state = {
		page,
		sent: [] as Sent[],
		/** How often the write permission was asked for. */
		asked: 0,
		fail: null as number | "offline" | null,
		/** Holds the next write back until called. */
		hold: null as Promise<void> | null,
		save(content: string) {
			Object.assign(page, { content, revisionId: `r${++revision}` });
		},
	};
	const json = (body: unknown, status = 200) => ({
		ok: status < 300,
		status,
		json: async () => body,
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init: RequestInit = {}) => {
			const { method = "GET" } = init;
			if (url.includes("/revisions") || url.includes("/tree")) return json([]);
			if (url.includes("writable=true")) {
				state.asked++;
				return json(writable.map((id) => ({ id })));
			}
			// Without a project to see, the page says access is pending instead.
			if (url.startsWith("/api/projects"))
				return json([{ id: "p1", name: "One", slug: "one", key: "ONE" }]);
			if (/\/api\/workspaces\/[^/?]+$/.test(url)) return json({ currentUserRole: role });
			if (url.startsWith("/api/wiki/other"))
				return json({ ...page, id: "w2", slug: "other", title: "Other", content: "Other." });
			if (!url.startsWith("/api/wiki/my-page")) return json([]);
			if (url.endsWith("/draft")) return json(null);
			if (method === "GET") return json({ ...page });
			const body = JSON.parse(init.body as string) as Sent;
			state.sent.push({ ...body, ...(init.keepalive ? { keepalive: true } : {}) });
			await state.hold;
			if (state.fail === "offline") throw new TypeError("Failed to fetch");
			if (state.fail) return json({ error: "No." }, state.fail);
			let content = page.content;
			for (const t of body.tasks) content = setTask(content, t.line, t.checked);
			state.save(content);
			return json({ ok: true, revisionId: page.revisionId });
		})
	);
	return state;
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>("input.task-box"));
const ticked = () => boxes().map((b) => b.checked);
const click = async (i: number) => {
	fireEvent.click(boxes()[i]);
	await wait(50);
};
const press = async (name: string) => {
	fireEvent.click(screen.getByRole("button", { name }));
	await wait(50);
};
const leave = async () => {
	history.pushState(null, "", "/wiki/other");
	window.dispatchEvent(new PopStateEvent("popstate"));
	await wait(50);
};

async function open() {
	render(<WikiPage slug="my-page" workspaceSlug="ws" />);
	await wait(100);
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

describe("checklist boxes on a wiki page", () => {
	it("are enabled and named after their item", async () => {
		server();
		await open();
		expect(boxes().map((b) => b.disabled)).toEqual([false, false, false, false]);
		expect(boxes().map((b) => b.getAttribute("aria-label"))).toEqual([
			"Milk",
			"Milk",
			"Eggs",
			"Brown",
		]);
	});

	it("leaves a code block's copy button out of the name", async () => {
		server({ content: "- [ ] Run this\n\n  ```\n  make\n  ```" });
		await open();
		expect(boxes()[0].getAttribute("aria-label")).toMatch(/^Run this\s*make$/);
	});

	// The API's writable list is empty for the anonymous public viewer too.
	it.each([
		["a member who can only read the project", { writable: ["p2"] }],
		["the public viewer", { writable: [], role: "viewer" }],
		["a member, on a page with no project", { projectId: null }],
	])("are disabled for %s, and nothing is sent", async (_who, as) => {
		const s = server(as);
		await open();
		expect(boxes().map((b) => b.disabled)).toEqual([true, true, true, true]);
		// Not fireEvent, which toggles a disabled box where a browser doesn't.
		boxes()[0].click();
		await wait(2000);
		expect(ticked()[0]).toBe(false);
		expect(s.sent).toEqual([]);
	});

	it("are enabled for an admin on a page with no project", async () => {
		server({ writable: [], role: "admin", projectId: null });
		await open();
		expect(boxes().map((b) => b.disabled)).toEqual([false, false, false, false]);
	});

	it("sends a burst once, without redrawing the page", async () => {
		const s = server();
		await open();
		const drawn = boxes();
		await click(1);
		await wait(1000);
		await click(2);
		await wait(1000);
		await click(3);
		expect(s.sent).toEqual([]);
		await wait(1500);
		expect(s.sent).toEqual([
			{
				op: "set_tasks",
				baseRevisionId: "r1",
				tasks: [
					{ line: 2, checked: true },
					{ line: 3, checked: false },
					{ line: 4, checked: true },
				],
			},
		]);
		expect(boxes().every((b, i) => b === drawn[i])).toBe(true);
		expect(ticked()).toEqual([false, true, false, true]);

		expect(s.asked).toBe(1);

		await press("Edit");
		expect(screen.getByLabelText<HTMLTextAreaElement>("text").value).toBe(s.page.content);
	});

	it("keeps ticks made while a send is on its way, and sends them once", async () => {
		const s = server();
		await open();
		let release = () => {};
		s.hold = new Promise((resolve) => {
			release = resolve;
		});
		await click(0);
		await wait(1500);
		await click(1);
		await wait(1500);
		expect(s.sent).toHaveLength(1);
		expect(ticked()).toEqual([true, true, true, false]);
		release();
		await wait(100);
		expect(s.sent.map((p) => p.tasks)).toEqual([
			[{ line: 1, checked: true }],
			[{ line: 2, checked: true }],
		]);
		await click(3);
		await wait(1600);
		expect(s.sent[2].baseRevisionId).toBe("r3");
		expect(ticked()).toEqual([true, true, true, true]);
	});

	it("are right after the page is drawn again", async () => {
		server();
		await open();
		await click(0);
		await wait(1600);
		await press("Edit");
		expect(boxes()).toEqual([]);
		await press("Done");
		expect(ticked()).toEqual([true, false, true, false]);
	});

	it("sends pending ticks before the editor opens", async () => {
		const s = server();
		await open();
		await click(0);
		await press("Edit");
		expect(s.sent).toHaveLength(1);
		expect(screen.getByLabelText<HTMLTextAreaElement>("text").value).toBe(s.page.content);
		expect(s.page.content).toContain("- [x] Milk");
	});

	it("sends pending ticks on going to another page", async () => {
		const s = server();
		await open();
		await click(0);
		await leave();
		expect(s.sent).toHaveLength(1);
		expect(screen.getByText("Other.")).toBeTruthy();
	});

	it("sends pending ticks as the tab closes", async () => {
		const s = server();
		await open();
		await click(0);
		window.dispatchEvent(new Event("pagehide"));
		await wait(50);
		expect(s.sent).toMatchObject([{ keepalive: true }]);
		await wait(2000);
		expect(s.sent).toHaveLength(1);
	});

	it.each([
		[409, /The page changed/],
		[403, /Your tick wasn't saved: No\./],
		["offline" as const, /No connection/],
	])("shows the truth and says so when a send fails (%s)", async (fail, message) => {
		const s = server();
		await open();
		s.fail = fail;
		if (fail === 409) s.save(`${CONTENT}\n- [ ] Bread`);
		await click(0);
		await wait(1600);
		expect(screen.getByRole("alert").textContent).toMatch(message);
		expect(ticked()[0]).toBe(false);
		expect(boxes()).toHaveLength(fail === 409 ? 5 : 4);
	});

	it("says so on the next page when ticks left behind fail", async () => {
		const s = server();
		s.fail = 403;
		await open();
		await click(0);
		await leave();
		expect(screen.getByText(/Your ticks on "My Page" weren't saved/)).toBeTruthy();
	});

	it("leaves a box alone that has no line", async () => {
		const s = server();
		await open();
		vi.mocked(findTaskLine).mockReturnValueOnce(null);
		await click(0);
		expect(ticked()[0]).toBe(false);
		expect(screen.getByRole("alert").textContent).toMatch(/couldn't be matched/);
		await wait(2000);
		expect(s.sent).toEqual([]);
	});
});
