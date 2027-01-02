import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetApiFetchStateForTests } from "../../utils/api-client";
import WikiPage from "../WikiPage";

// PROJ-825: the "Linked from" list under a wiki page.

vi.mock("./ContentEditor", () => ({
	ContentEditor: ({ value }: { value: string }) => <textarea aria-label="text" value={value} />,
}));

const link = (pageId: string, title: string, snippet: string | null = null) => ({
	linkId: `${pageId}-${snippet}`,
	pageId,
	slug: pageId,
	title,
	url: `/wiki/${pageId}`,
	snippet,
});

const page = (id: string, slug: string) => ({
	id,
	slug,
	title: `Title of ${slug}`,
	content: `Body of ${slug}.`,
	revisionId: "r1",
	parent_id: null,
	updated_at: 1000,
	project_id: "p1",
	tags: [],
	owners: [],
});

/** `backlinks` is each page's reply: a list, a status to fail with, or a promise of a list. */
function server(backlinks: Record<string, unknown>) {
	const json = (body: unknown, status = 200) => ({
		ok: status < 300,
		status,
		json: async () => body,
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => {
			if (url.startsWith("/api/projects"))
				return json([{ id: "p1", name: "One", slug: "one", key: "ONE" }]);
			const asked = /^\/api\/wiki\/([^/?]+)\/backlinks$/.exec(url);
			if (asked) {
				const reply = await backlinks[asked[1]];
				return typeof reply === "number" ? json({ error: "No." }, reply) : json(reply ?? []);
			}
			if (url === "/api/wiki/my-page") return json(page("w1", "my-page"));
			if (url === "/api/wiki/other") return json(page("w2", "other"));
			return json(url.endsWith("/draft") ? null : []);
		})
	);
}

const wait = () => vi.advanceTimersByTimeAsync(100);
const heading = () => screen.queryByRole("heading", { name: "Linked from" });
const listed = () => {
	const list = heading()?.parentElement?.querySelector("ul");
	return Array.from(list?.querySelectorAll("a") ?? [], (a) => a.textContent);
};
const goTo = async (slug: string) => {
	history.pushState(null, "", `/wiki/${slug}`);
	window.dispatchEvent(new PopStateEvent("popstate"));
	await wait();
};

async function open() {
	render(<WikiPage slug="my-page" workspaceSlug="ws" />);
	await wait();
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

describe("Linked from", () => {
	it("lists each linking page once, by title, with its first snippet as plain text", async () => {
		server({
			"my-page": [
				link("b", "Beta"),
				link("a", "Alpha"),
				link("b", "Beta", "see <b>this</b>"),
				link("b", "Beta", "and again"),
			],
		});
		await open();
		expect(listed()).toEqual(["Alpha", "Beta"]);
		expect(screen.getByRole("link", { name: "Beta" }).getAttribute("href")).toBe("/wiki/b");
		expect(screen.getByText("see <b>this</b>")).toBeTruthy();
		expect(screen.queryByText("and again")).toBeNull();
	});

	it("opens the linking page without leaving the app", async () => {
		server({ "my-page": [link("w2", "Other")].map((l) => ({ ...l, slug: "other" })) });
		await open();
		const notPrevented = fireEvent.click(screen.getByRole("link", { name: "Other" }));
		await wait();
		expect(notPrevented).toBe(false);
		expect(window.location.pathname).toBe("/wiki/other");
		expect(screen.getByText("Body of other.")).toBeTruthy();
	});

	it("leaves a modified click to the browser", async () => {
		server({ "my-page": [link("a", "Alpha")] });
		await open();
		expect(fireEvent.click(screen.getByRole("link", { name: "Alpha" }), { ctrlKey: true })).toBe(
			true
		);
		expect(window.location.pathname).toBe("/wiki/my-page");
	});

	it.each([
		["no page links here", []],
		["the request fails", 500],
		["only the page itself links here", [link("w1", "Title of my-page")]],
	])("shows nothing when %s", async (_when, reply) => {
		server({ "my-page": reply });
		await open();
		expect(screen.getByText("Body of my-page.")).toBeTruthy();
		expect(heading()).toBeNull();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("leaves the page's link to itself out of the list", async () => {
		server({ "my-page": [link("w1", "Title of my-page"), link("a", "Alpha")] });
		await open();
		expect(listed()).toEqual(["Alpha"]);
	});

	it("is hidden while editing", async () => {
		server({ "my-page": [link("a", "Alpha")] });
		await open();
		expect(heading()).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Edit" }));
		await wait();
		expect(screen.getByRole("textbox", { name: "text" })).toBeTruthy();
		expect(heading()).toBeNull();
	});

	it("ignores a late reply for the page the reader has left", async () => {
		let answer = (_links: unknown) => {};
		server({
			"my-page": new Promise((resolve) => {
				answer = resolve;
			}),
			other: [link("b", "Beta")],
		});
		await open();
		// The article doesn't wait for the list.
		expect(screen.getByText("Body of my-page.")).toBeTruthy();
		await goTo("other");
		expect(listed()).toEqual(["Beta"]);
		answer([link("a", "Alpha")]);
		await wait();
		expect(listed()).toEqual(["Beta"]);
	});

	it("never shows the previous page's list under the next page", async () => {
		server({ "my-page": [link("a", "Alpha")], other: new Promise(() => {}) });
		await open();
		expect(listed()).toEqual(["Alpha"]);
		await goTo("other");
		expect(screen.getByText("Body of other.")).toBeTruthy();
		expect(heading()).toBeNull();
	});

	it("shows the first 10 until asked for all, and keeps focus", async () => {
		const names = Array.from({ length: 12 }, (_, i) => `Page ${String(i + 1).padStart(2, "0")}`);
		server({ "my-page": names.map((name) => link(name, name)) });
		await open();
		expect(listed()).toEqual(names.slice(0, 10));
		const more = screen.getByRole("button", { name: "Show all 12" });
		more.focus();
		fireEvent.click(more);
		await wait();
		expect(listed()).toEqual(names);
		expect(screen.queryByRole("button", { name: "Show all 12" })).toBeNull();
		expect(document.activeElement?.textContent).toBe("Page 11");
	});

	it("has no button for 10", async () => {
		server({ "my-page": Array.from({ length: 10 }, (_, i) => link(`p${i}`, `P${i}`)) });
		await open();
		expect(listed()).toHaveLength(10);
		expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
	});
});
