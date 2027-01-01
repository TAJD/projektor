import { act, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n/client";
import { resetLocalesForTests } from "../../i18n/locales";
import { resetI18nForTests } from "../../i18n/runtime";
import { __resetApiFetchStateForTests } from "../../utils/api-client";
import { __resetQuickSwitcherForTests, QuickSwitcher } from "./QuickSwitcher";

const PROJECTS = [{ id: "p-alpha", key: "ALP", name: "Alpha" }];
const PAGE = { id: "w1", slug: "deploy-guide", title: "Deploy guide", project_id: "p-alpha" };
const issue = (number: number, title: string) => ({
	id: `i${number}`,
	number,
	title,
	status: "in_progress",
	project_key: "ALP",
});

const json = (data: unknown, status = 200) => ({
	ok: status < 400,
	status,
	json: () => Promise.resolve(data),
});

type Reply = (url: URL) => unknown;
const offline = () => Promise.reject(new TypeError("network"));

function stubApi({
	projects = (() => json(PROJECTS)) as Reply,
	pages = (() => json([PAGE])) as Reply,
	issues = (() => json([issue(3, "Deploy script")])) as Reply,
	byRef = (() => json({ error: "Issue not found" }, 404)) as Reply,
} = {}) {
	const fetchMock = vi.fn(async (path: string) => {
		const url = new URL(path, "http://test");
		if (url.pathname === "/api/projects") return projects(url);
		if (url.pathname === "/api/wiki/search") return pages(url);
		if (url.pathname === "/api/issues/search") return issues(url);
		if (url.pathname.startsWith("/api/issues/")) return byRef(url);
		throw new Error(`unexpected fetch: ${path}`);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

const requested = (fetchMock: ReturnType<typeof stubApi>) =>
	fetchMock.mock.calls.map(([path]) => path).filter((p) => !p.startsWith("/api/projects"));

const trigger = () => screen.findByRole("button", { name: "Search" });
const box = () => screen.findByRole("combobox") as Promise<HTMLInputElement>;
const shortcut = (target: Element = document.body, init: KeyboardEventInit = {}) =>
	fireEvent.keyDown(target, { key: "k", code: "KeyK", ctrlKey: true, ...init });
const options = () => screen.queryAllByRole("option");
const names = () => options().map((o) => o.textContent);

const page = () => render(<QuickSwitcher workspaceSlug="acme" />);

async function openBox() {
	fireEvent.click(await trigger());
	const input = await box();
	await waitFor(() => expect(document.activeElement).toBe(input));
	return input;
}

function type(input: HTMLInputElement, value: string) {
	fireEvent.input(input, { target: { value } });
}

async function search(value = "depl") {
	const input = await openBox();
	type(input, value);
	await waitFor(() => expect(options().length).toBeGreaterThan(0));
	return input;
}

const platform = (value: string) => vi.spyOn(navigator, "platform", "get").mockReturnValue(value);

beforeEach(() => {
	__resetApiFetchStateForTests();
	__resetQuickSwitcherForTests();
	platform("Win32");
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("who sees the button", () => {
	it("is shown to anyone who can list projects, even none", async () => {
		stubApi({ projects: () => json([]) });
		page();
		const button = await trigger();
		expect(button.getAttribute("aria-haspopup")).toBe("dialog");
		expect(button.getAttribute("aria-keyshortcuts")).toBe("Control+K");
		expect(button.title).toBe("Search (Ctrl+K)");
	});

	it.each([401, 403])("is absent, and the shortcut ignored, after a %i", async (status) => {
		const fetchMock = stubApi({ projects: () => json({ error: "no" }, status) });
		page();
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		await act(async () => {});
		expect(screen.queryByRole("button")).toBeNull();
		expect(shortcut()).toBe(true);
	});

	it("is shown when offline, so the box can say so", async () => {
		stubApi({ projects: offline, pages: offline, issues: offline });
		page();
		const input = await openBox();
		type(input, "depl");
		await waitFor(() => expect(screen.getByRole("status").textContent).toContain("You're offline"));
	});
});

describe("keyboard shortcut", () => {
	it.each([
		["an input", "<input />"],
		["a textarea", "<textarea></textarea>"],
		["an editor", '<div contenteditable="true"><p></p></div>'],
	])("works while typing in %s, and Escape gives focus back", async (_name, html) => {
		stubApi();
		page();
		await trigger();
		const host = document.createElement("div");
		host.innerHTML = html;
		document.body.appendChild(host);
		const field = host.firstElementChild as HTMLElement;
		field.tabIndex = 0;
		field.focus();
		expect(shortcut(field)).toBe(false);
		const input = await box();
		await waitFor(() => expect(document.activeElement).toBe(input));
		fireEvent.keyDown(input, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(field));
		host.remove();
	});

	it("leaves other keys, handled events and repeats alone", async () => {
		stubApi();
		page();
		await trigger();
		shortcut(document.body, { ctrlKey: false });
		shortcut(document.body, { altKey: true });
		shortcut(document.body, { shiftKey: true });
		shortcut(document.body, { ctrlKey: false, metaKey: true });
		shortcut(document.body, { repeat: true });
		const taken = (e: Event) => e.preventDefault();
		document.body.addEventListener("keydown", taken);
		shortcut();
		document.body.removeEventListener("keydown", taken);
		await act(async () => {});
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("is ignored while another dialog is open", async () => {
		stubApi();
		page();
		await trigger();
		const other = document.createElement("div");
		other.setAttribute("aria-modal", "true");
		document.body.appendChild(other);
		expect(shortcut()).toBe(true);
		await act(async () => {});
		expect(screen.queryByRole("dialog")).toBeNull();
		other.remove();
	});

	it("keeps the browser's search bar shut while already open", async () => {
		stubApi();
		page();
		const input = await openBox();
		expect(shortcut(input)).toBe(false);
	});

	it("is Cmd+K on a Mac, leaving Ctrl+K to the editor", async () => {
		platform("MacIntel");
		stubApi();
		page();
		const button = await trigger();
		expect(button.title).toBe("Search (⌘K)");
		expect(button.getAttribute("aria-keyshortcuts")).toBe("Meta+K");
		expect(shortcut()).toBe(true);
		expect(shortcut(document.body, { ctrlKey: false, metaKey: true })).toBe(false);
		expect(await screen.findByRole("dialog")).toBeTruthy();
	});
});

describe("results", () => {
	it("shows a hint and asks nothing before anything is typed", async () => {
		const fetchMock = stubApi();
		page();
		const input = await openBox();
		expect(screen.getByRole("dialog").textContent).toContain("such as PROJ-42");
		expect(input.getAttribute("aria-expanded")).toBe("false");
		type(input, "   ");
		await act(async () => {});
		expect(requested(fetchMock)).toEqual([]);
	});

	it("searches titles and lists pages and issues as links in labelled groups", async () => {
		const fetchMock = stubApi();
		page();
		const input = await search("  depl ");
		expect(requested(fetchMock).sort()).toEqual([
			"/api/issues/search?q=depl&limit=6&titlePrefix=true",
			"/api/wiki/search?q=depl&limit=6&titlePrefix=true",
		]);
		expect(screen.getByRole("group", { name: "Pages" })).toBeTruthy();
		expect(screen.getByRole("group", { name: "Issues" })).toBeTruthy();
		expect(names()).toEqual(["Deploy guideALP", "ALP-3Deploy scriptin progress"]);
		expect(options().map((o) => o.getAttribute("href"))).toEqual([
			"/wiki/deploy-guide",
			"/projects/ALP/issues/3/deploy-script",
		]);
		expect(input.getAttribute("aria-expanded")).toBe("true");
		expect(input.getAttribute("aria-controls")).toBe(screen.getByRole("listbox").id);
		expect(screen.getByRole("status").textContent).toBe("2 results");
	});

	it("puts the issue a ref names first, once", async () => {
		const fetchMock = stubApi({
			byRef: () => json(issue(42, "The answer")),
			issues: () => json([issue(3, "Mentions ALP-42"), issue(42, "The answer")]),
		});
		page();
		await search("alp-42");
		expect(requested(fetchMock)).toContain("/api/issues/ALP-42");
		expect(names()).toEqual([
			"ALP-42The answerin progress",
			"ALP-3Mentions ALP-42in progress",
			"Deploy guideALP",
		]);
		expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
	});

	it("treats an unknown ref as no such issue, not a failure", async () => {
		stubApi({ pages: () => json([]), issues: () => json([]) });
		page();
		type(await openBox(), "ALP-999");
		await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Nothing found."));
		expect(options()).toHaveLength(0);
	});

	it("ignores replies to earlier text and drops old results at once", async () => {
		let finishSlow: (v: unknown) => void = () => {};
		const fetchMock = stubApi({
			pages: (url) => {
				const q = url.searchParams.get("q");
				if (q === "slow") return new Promise((resolve) => (finishSlow = resolve));
				return json([{ ...PAGE, title: `Page for ${q}` }]);
			},
			issues: () => json([]),
		});
		page();
		const input = await search("first");
		type(input, "slow");
		await waitFor(() => expect(options()).toHaveLength(0));
		await waitFor(() => expect(requested(fetchMock).join()).toContain("q=slow"));
		type(input, "last");
		await waitFor(() => expect(names()).toEqual(["Page for lastALP"]));
		await act(async () => finishSlow(json([{ ...PAGE, title: "Late" }])));
		expect(names()).toEqual(["Page for lastALP"]);
	});

	it("moves with the arrows, Home and End, and Enter clicks the active link", async () => {
		stubApi();
		page();
		const input = await search();
		const clicked: string[] = [];
		const record = (e: Event) => {
			e.preventDefault();
			clicked.push((e.target as HTMLElement).closest("a")?.getAttribute("href") ?? "");
		};
		document.addEventListener("click", record);
		const active = () => input.getAttribute("aria-activedescendant");
		const [first, second] = options().map((o) => o.id);
		expect(active()).toBe(first);
		for (const [key, id] of [
			["ArrowDown", second],
			["ArrowDown", first],
			["ArrowUp", second],
			["Home", first],
			["End", second],
		]) {
			fireEvent.keyDown(input, { key });
			await waitFor(() => expect(active()).toBe(id));
		}
		fireEvent.keyDown(input, { key: "Enter" });
		expect(clicked).toEqual(["/projects/ALP/issues/3/deploy-script"]);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		document.removeEventListener("click", record);
	});

	it("stays open on a click that opens another tab", async () => {
		stubApi();
		page();
		await search();
		const stop = (e: Event) => e.preventDefault();
		document.addEventListener("click", stop);
		fireEvent.click(options()[0] as Element, { ctrlKey: true });
		await act(async () => {});
		expect(screen.getByRole("dialog")).toBeTruthy();
		document.removeEventListener("click", stop);
	});

	it("starts empty each time it opens", async () => {
		stubApi();
		page();
		const input = await search();
		fireEvent.keyDown(input, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect((await openBox()).value).toBe("");
		expect(options()).toHaveLength(0);
	});

	it.each([
		["pages", { pages: () => json({ error: "x" }, 500) }, "Couldn't search pages."],
		["issues", { issues: () => json({ error: "x" }, 500) }, "Couldn't search issues."],
	])("keeps the other results when the %s search fails", async (_name, api, message) => {
		stubApi(api);
		page();
		await search();
		expect(options()).toHaveLength(1);
		expect(screen.getByRole("status").textContent).toContain(message);
	});

	it("says it couldn't search when both fail", async () => {
		const fail = () => json({ error: "x" }, 500);
		stubApi({ pages: fail, issues: fail });
		page();
		type(await openBox(), "depl");
		await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Couldn't search."));
	});
});

describe("localization", () => {
	afterEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		document.documentElement.removeAttribute("lang");
	});

	it("uses the active language", async () => {
		await setLocale("tr");
		stubApi();
		page();
		fireEvent.click(await screen.findByRole("button", { name: "Ara" }));
		expect(await screen.findByRole("dialog", { name: "Sayfa ve iş ara" })).toBeTruthy();
	});
});
