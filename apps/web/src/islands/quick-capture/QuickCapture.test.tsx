import { act, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n/client";
import { resetLocalesForTests } from "../../i18n/locales";
import { resetI18nForTests } from "../../i18n/runtime";
import { __resetProjectStoreForTests, currentProject } from "../../lib/project-context";
import { __resetQuickCaptureButtonForTests, QuickCapture } from "./QuickCapture";
import { __resetQuickCaptureForTests } from "./QuickCaptureLayer";

const ALPHA = { id: "p-alpha", key: "ALP", name: "Alpha" };
const BETA = { id: "p-beta", key: "BET", name: "Beta" };

type Post = (body: unknown) => Promise<unknown>;

const json = (data: unknown, status = 200) => ({
	ok: status < 400,
	status,
	json: () => Promise.resolve(data),
});

function stubApi({
	projects = [ALPHA, BETA] as unknown,
	post = (async () => json({ id: "i1", number: 7 })) as Post,
} = {}) {
	const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
		if (init?.method === "POST") return post(JSON.parse(String(init.body)));
		if (url.includes("writable=true")) return json(projects);
		throw new Error(`unexpected fetch: ${url}`);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

const posts = (fetchMock: ReturnType<typeof stubApi>) =>
	fetchMock.mock.calls
		.filter(([, init]) => init?.method === "POST")
		.map(([, init]) => JSON.parse(String(init?.body)));

const trigger = () => screen.findByRole("button", { name: "Quick capture" });
const titleBox = () => screen.findByRole("textbox", { name: "Title" }) as Promise<HTMLInputElement>;
const shortcut = (target: Element = document.body, init: KeyboardEventInit = {}) =>
	fireEvent.keyDown(target, { key: "N", code: "KeyN", altKey: true, shiftKey: true, ...init });

async function openBox() {
	fireEvent.click(await trigger());
	const input = await titleBox();
	await waitFor(() => expect(document.activeElement).toBe(input));
	return input;
}

function type(input: HTMLInputElement, value: string) {
	fireEvent.input(input, { target: { value } });
}

async function submit(input: HTMLInputElement) {
	await waitFor(() =>
		expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false)
	);
	fireEvent.submit(input.closest("form") as HTMLFormElement);
}

const page = () => render(<QuickCapture workspaceSlug="acme" />);

beforeEach(() => {
	localStorage.clear();
	__resetProjectStoreForTests();
	__resetQuickCaptureButtonForTests();
	__resetQuickCaptureForTests();
});

describe("who sees the button", () => {
	it("asks only for projects the person can write to, most recently opened first", async () => {
		const fetchMock = stubApi();
		page();
		await trigger();
		expect(fetchMock.mock.calls[0]?.[0]).toBe(
			"/api/workspaces/acme/projects?writable=true&orderBy=recent"
		);
	});

	// The server answers with an empty list for the public viewer and for read-only members.
	it("is absent for someone who can't write to any project, and the shortcut does nothing", async () => {
		const fetchMock = stubApi({ projects: [] });
		page();
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		await act(async () => {});
		expect(screen.queryByRole("button")).toBeNull();
		shortcut();
		await act(async () => {});
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("is absent when the request is refused", async () => {
		const fetchMock = vi.fn().mockResolvedValue(json({ error: "Unauthorized" }, 401));
		vi.stubGlobal("fetch", fetchMock);
		page();
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		await act(async () => {});
		expect(screen.queryByRole("button")).toBeNull();
	});
});

describe("keyboard shortcut", () => {
	it("opens the box and is named on the button's tooltip", async () => {
		stubApi();
		page();
		expect((await trigger()).title).toContain("Alt+Shift+N");
		shortcut();
		expect(await screen.findByRole("dialog", { name: "Quick capture" })).toBeTruthy();
	});

	it("works from the physical key when Option changes the character", async () => {
		stubApi();
		page();
		await trigger();
		shortcut(document.body, { key: "˜" });
		expect(await screen.findByRole("dialog")).toBeTruthy();
	});

	it.each([
		["an input", "<input />"],
		["a textarea", "<textarea></textarea>"],
		["a select", "<select></select>"],
		["an editor", '<div contenteditable="true"><p></p></div>'],
	])("is ignored while typing in %s", async (_name, html) => {
		stubApi();
		page();
		await trigger();
		const host = document.createElement("div");
		host.innerHTML = html;
		document.body.appendChild(host);
		const field = host.querySelector("p") ?? (host.firstElementChild as Element);
		const notCancelled = shortcut(field);
		await act(async () => {});
		expect(notCancelled).toBe(true);
		expect(screen.queryByRole("dialog")).toBeNull();
		host.remove();
	});

	it("is ignored without both modifiers, and while another dialog is open", async () => {
		stubApi();
		page();
		await trigger();
		shortcut(document.body, { altKey: false });
		shortcut(document.body, { shiftKey: false });
		shortcut(document.body, { ctrlKey: true });
		const other = document.createElement("div");
		other.setAttribute("aria-modal", "true");
		document.body.appendChild(other);
		shortcut();
		await act(async () => {});
		expect(screen.queryByRole("dialog")).toBeNull();
		other.remove();
	});

	it("stops listening once the page is replaced", async () => {
		stubApi();
		const first = page();
		await trigger();
		expect(shortcut()).toBe(false);
		first.unmount();
		expect(shortcut()).toBe(true);
	});
});

describe("choosing the project", () => {
	it("starts on the current project", async () => {
		currentProject.value = { ...BETA, slug: null, color: null };
		const fetchMock = stubApi();
		page();
		const input = await openBox();
		type(input, "Thought");
		await submit(input);
		await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));
		expect(posts(fetchMock)[0]).toEqual({ projectId: BETA.id, title: "Thought" });
	});

	it("otherwise starts on the most recent writable one, and can be changed", async () => {
		currentProject.value = { id: "read-only", key: "RO", name: "RO", slug: null, color: null };
		const fetchMock = stubApi();
		page();
		const input = await openBox();
		const select = screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement;
		expect(select.value).toBe(ALPHA.id);
		fireEvent.change(select, { target: { value: BETA.id } });
		type(input, "Thought");
		await submit(input);
		await waitFor(() => expect(posts(fetchMock)[0]?.projectId).toBe(BETA.id));
	});

	it("never writes a project id to storage", async () => {
		stubApi();
		page();
		const input = await openBox();
		fireEvent.change(screen.getByRole("combobox"), { target: { value: BETA.id } });
		type(input, "Thought");
		expect(JSON.stringify({ ...localStorage })).not.toContain(BETA.id);
	});
});

describe("saving", () => {
	it("sends no status, returns focus and links to the new issue", async () => {
		const fetchMock = stubApi();
		page();
		const field = document.createElement("textarea");
		field.value = "half written";
		document.body.appendChild(field);
		const button = await trigger();
		button.focus();
		const input = await openBox();
		type(input, "  Fix the thing  ");
		await submit(input);

		const link = await screen.findByRole("link", { name: "ALP-7" });
		expect(link.getAttribute("href")).toBe("/projects/ALP/issues/7/fix-the-thing");
		expect(screen.getByRole("link", { name: "Add details" }).getAttribute("href")).toBe(
			link.getAttribute("href")
		);
		expect(screen.getByRole("status").contains(link)).toBe(true);
		expect(screen.queryByRole("dialog")).toBeNull();
		await waitFor(() => expect(document.activeElement).toBe(button));
		expect(field.value).toBe("half written");
		expect(posts(fetchMock)).toEqual([{ projectId: ALPHA.id, title: "Fix the thing" }]);
		field.remove();
	});

	it("saves once however often Enter is pressed", async () => {
		let finish: (v: unknown) => void = () => {};
		const fetchMock = stubApi({ post: () => new Promise((resolve) => (finish = resolve)) });
		page();
		const input = await openBox();
		type(input, "Once");
		await submit(input);
		fireEvent.submit(input.closest("form") as HTMLFormElement);
		fireEvent.submit(input.closest("form") as HTMLFormElement);
		expect(fireEvent.keyDown(input, { key: "Enter", repeat: true })).toBe(false);
		await act(async () => finish(json({ id: "i1", number: 7 })));
		expect(posts(fetchMock)).toHaveLength(1);
	});

	it("keeps the title and says why when saving fails", async () => {
		stubApi({ post: async () => json({ error: "Insufficient permissions" }, 403) });
		page();
		const input = await openBox();
		type(input, "Keep me");
		await submit(input);
		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("Insufficient permissions");
		expect(input.value).toBe("Keep me");
	});

	it("says so when offline", async () => {
		stubApi({ post: () => Promise.reject(new TypeError("network")) });
		page();
		const input = await openBox();
		type(input, "Keep me");
		await submit(input);
		expect((await screen.findByRole("alert")).textContent).toContain("offline");
	});

	it("reports a failure that lands after the box was closed", async () => {
		let finish: (v: unknown) => void = () => {};
		stubApi({ post: () => new Promise((resolve) => (finish = resolve)) });
		page();
		const input = await openBox();
		type(input, "Keep me");
		await submit(input);
		fireEvent.keyDown(document, { key: "Escape" });
		await act(async () => finish(json({ error: "Boom" }, 500)));
		await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Boom"));
		expect((await openBox()).value).toBe("Keep me");
	});
});

describe("closing by accident", () => {
	it.each([
		["Escape", () => fireEvent.keyDown(document, { key: "Escape" })],
		[
			"a backdrop tap",
			() => fireEvent.click(screen.getByRole("dialog").parentElement as HTMLElement),
		],
	])("keeps the title after %s", async (_name, close) => {
		stubApi();
		page();
		type(await openBox(), "Not lost");
		close();
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect((await openBox()).value).toBe("Not lost");
	});

	it("keeps the title across a page reload", async () => {
		stubApi();
		const first = page();
		type(await openBox(), "Survives");
		first.unmount();
		__resetQuickCaptureForTests();
		page();
		expect((await openBox()).value).toBe("Survives");
	});
});

describe("localization", () => {
	afterEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		document.documentElement.removeAttribute("lang");
	});

	it("uses the active language for its labels and updates a kept-title error in place", async () => {
		await setLocale("tr");
		stubApi({ post: async () => json({ error: "Insufficient permissions" }, 403) });
		page();

		const button = await screen.findByRole("button", { name: "Hızlı yakalama" });
		expect(button.title).toContain("Hızlı yakalama (");
		fireEvent.click(button);

		await screen.findByRole("dialog", { name: "Hızlı yakalama" });
		const input = (await screen.findByRole("textbox", { name: "Başlık" })) as HTMLInputElement;
		expect(input.placeholder).toBe("Aklınızda ne var?");
		expect(screen.getByRole("combobox", { name: "Proje" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Kaydet" })).toBeTruthy();

		type(input, "Kaydet");
		await waitFor(() =>
			expect((screen.getByRole("button", { name: "Kaydet" }) as HTMLButtonElement).disabled).toBe(
				false
			)
		);
		fireEvent.submit(input.closest("form") as HTMLFormElement);

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("Kaydedilmedi (Insufficient permissions).");
		expect(alert.textContent).toContain("Başlığınız korunuyor.");

		await setLocale("en");
		await waitFor(() =>
			expect(screen.getByRole("alert").textContent).toBe(
				"Not saved (Insufficient permissions). Your title is kept."
			)
		);
	});
});
