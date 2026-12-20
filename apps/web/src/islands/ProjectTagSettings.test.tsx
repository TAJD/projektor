import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetApiFetchStateForTests } from "../utils/api-client";
import ProjectTagSettings from "./ProjectTagSettings";

type Tag = { id: string; name: string; color: string; usageCount: number };
type Call = { method: string; url: string; body: unknown };

let tags: Tag[];
let role: "admin" | "member" | null;
let calls: Call[];
let failWith: { status: number; error: string } | null;
let roleFails: boolean;
let respond: ((call: Call) => Promise<unknown> | undefined) | null;

function json(status: number, body: unknown) {
	return Promise.resolve({ ok: status < 400, status, json: async () => body });
}

beforeEach(() => {
	__resetApiFetchStateForTests();
	tags = [
		{ id: "t1", name: "bug", color: "#e5484d", usageCount: 3 },
		{ id: "t2", name: "Frontend", color: "#0090ff", usageCount: 1 },
	];
	role = "admin";
	calls = [];
	failWith = null;
	roleFails = false;
	respond = null;
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: unknown, opts?: RequestInit) => {
			const u = String(url);
			const method = opts?.method ?? "GET";
			if (u.includes("/projects?writable=true")) {
				if (roleFails) return json(500, { error: "boom" });
				return json(200, role ? [{ id: "p1", role }] : []);
			}
			if (method === "GET" && u.endsWith("/api/projects/p1/tags")) {
				return json(200, { items: tags.map((t) => ({ ...t })) });
			}
			const call = { method, url: u, body: opts?.body ? JSON.parse(String(opts.body)) : undefined };
			calls.push(call);
			const custom = respond?.(call);
			if (custom) return custom;
			if (failWith) return json(failWith.status, { error: failWith.error });
			return json(200, { ok: true });
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

async function renderAdmin() {
	render(<ProjectTagSettings projectId="p1" workspaceSlug="ws" />);
	await screen.findByRole("button", { name: "Edit tag bug" });
}

describe("ProjectTagSettings", () => {
	it("lists the project's tags with their usage counts", async () => {
		render(<ProjectTagSettings projectId="p1" workspaceSlug="ws" />);
		expect(await screen.findByText("bug")).toBeTruthy();
		expect(screen.getByText("3 issues")).toBeTruthy();
		expect(screen.getByText("Frontend")).toBeTruthy();
		expect(screen.getByText("1 issue")).toBeTruthy();
	});

	it("shows a non-admin the list read-only", async () => {
		role = "member";
		render(<ProjectTagSettings projectId="p1" workspaceSlug="ws" />);
		expect(await screen.findByText("Only project admins can change tags.")).toBeTruthy();
		expect(screen.getByText("bug")).toBeTruthy();
		expect(screen.queryByRole("button", { name: /Edit tag/ })).toBeNull();
		expect(screen.queryByRole("button", { name: /Delete tag/ })).toBeNull();
		expect(screen.queryByRole("textbox", { name: "New tag name" })).toBeNull();
	});

	it("adds a tag and reloads the list", async () => {
		await renderAdmin();
		fireEvent.input(screen.getByRole("textbox", { name: "New tag name" }), {
			target: { value: "  urgent " },
		});
		tags.push({ id: "t3", name: "urgent", color: "#46a758", usageCount: 0 });
		fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
		expect(await screen.findByText("urgent")).toBeTruthy();
		expect(calls).toEqual([
			{ method: "POST", url: "/api/projects/p1/tags", body: { name: "urgent" } },
		]);
		expect(screen.getByRole("status").textContent).toBe("Added “urgent”.");
	});

	it("shows the API's error when adding fails", async () => {
		failWith = { status: 409, error: 'The project already has a tag "bug"' };
		await renderAdmin();
		fireEvent.input(screen.getByRole("textbox", { name: "New tag name" }), {
			target: { value: "BUG" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
		expect((await screen.findByRole("alert")).textContent).toBe(
			'The project already has a tag "bug"'
		);
	});

	it("recolours a tag, sending only the colour", async () => {
		await renderAdmin();
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		const form = screen.getByRole("form", { name: "Edit tag bug" });
		expect(
			within(form).getByRole("button", { name: "Colour Red" }).getAttribute("aria-pressed")
		).toBe("true");
		fireEvent.click(within(form).getByRole("button", { name: "Colour Purple" }));
		fireEvent.click(within(form).getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(calls).toEqual([
				{ method: "PATCH", url: "/api/projects/p1/tags/t1", body: { color: "#8e4ec6" } },
			])
		);
	});

	it("renames a tag without a merge prompt when the new name is free", async () => {
		await renderAdmin();
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.input(screen.getByRole("textbox", { name: "Tag name" }), {
			target: { value: "defect" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(calls).toEqual([
				{ method: "PATCH", url: "/api/projects/p1/tags/t1", body: { name: "defect" } },
			])
		);
	});

	it("asks before a rename merges into an existing tag, saying how many issues move", async () => {
		await renderAdmin();
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.input(screen.getByRole("textbox", { name: "Tag name" }), {
			target: { value: "Frontend" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(
			await screen.findByText(
				"“Frontend” already exists. Merging moves 3 issues from “bug” to “Frontend” and deletes “bug”."
			)
		).toBeTruthy();
		expect(calls).toEqual([]);

		fireEvent.click(screen.getByRole("button", { name: "Back" }));
		expect(screen.queryByText(/already exists/)).toBeNull();
		expect(calls).toEqual([]);

		fireEvent.input(screen.getByRole("textbox", { name: "Tag name" }), {
			target: { value: "frontend" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(
			await screen.findByText(
				"“Frontend” already exists. Merging moves 3 issues from “bug” to “Frontend”, renames it “frontend” and deletes “bug”."
			)
		).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Merge into “Frontend”" }));
		await waitFor(() =>
			expect(calls).toEqual([
				{ method: "PATCH", url: "/api/projects/p1/tags/t1", body: { name: "frontend" } },
			])
		);
		expect(await screen.findByRole("status")).toHaveProperty(
			"textContent",
			"Merged “bug” into “frontend”."
		);
	});

	it("treats a change of case as a rename, not a merge", async () => {
		await renderAdmin();
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.input(screen.getByRole("textbox", { name: "Tag name" }), {
			target: { value: "Bug" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(calls).toEqual([
				{ method: "PATCH", url: "/api/projects/p1/tags/t1", body: { name: "Bug" } },
			])
		);
	});

	it("confirms a delete with the usage count before sending it", async () => {
		await renderAdmin();
		fireEvent.click(screen.getByRole("button", { name: "Delete tag bug" }));
		const group = screen.getByRole("dialog", { name: "Delete tag bug" });
		expect(group.textContent).toContain("Delete “bug”? It will be removed from 3 issues.");
		fireEvent.click(within(group).getByRole("button", { name: "Cancel" }));
		expect(calls).toEqual([]);
		expect(document.activeElement?.getAttribute("aria-label")).toBe("Edit tag bug");

		fireEvent.click(screen.getByRole("button", { name: "Delete tag bug" }));
		tags = tags.filter((t) => t.id !== "t1");
		fireEvent.click(screen.getByRole("button", { name: "Delete tag" }));
		await waitFor(() => expect(screen.queryByText("bug")).toBeNull());
		expect(calls).toEqual([{ method: "DELETE", url: "/api/projects/p1/tags/t1", body: undefined }]);
	});

	it("shows the API's error when a delete is refused", async () => {
		failWith = { status: 403, error: "Managing a project's tags needs admin on the project" };
		await renderAdmin();
		fireEvent.click(screen.getByRole("button", { name: "Delete tag bug" }));
		fireEvent.click(screen.getByRole("button", { name: "Delete tag" }));
		expect((await screen.findByRole("alert")).textContent).toBe(
			"Managing a project's tags needs admin on the project"
		);
	});

	it("Escape backs out of an edit without reaching the dialog's Escape handler", async () => {
		await renderAdmin();
		const dialogEscape = vi.fn();
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !e.defaultPrevented) dialogEscape();
		};
		document.addEventListener("keydown", onKey);
		try {
			fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
			const input = screen.getByRole("textbox", { name: "Tag name" });
			expect(document.activeElement).toBe(input);
			fireEvent.keyDown(input, { key: "Escape" });
			expect(screen.queryByRole("form", { name: "Edit tag bug" })).toBeNull();
			expect(dialogEscape).not.toHaveBeenCalled();
			expect(calls).toEqual([]);
		} finally {
			document.removeEventListener("keydown", onKey);
		}
	});

	it("shows a viewer whose role lookup finds no grant the list read-only", async () => {
		role = null;
		render(<ProjectTagSettings projectId="p1" workspaceSlug="ws" />);
		expect(await screen.findByText("Only project admins can change tags.")).toBeTruthy();
		expect(screen.getByText("bug")).toBeTruthy();
		expect(screen.queryByRole("button", { name: /Edit tag/ })).toBeNull();
	});

	it("reports a failed role lookup with a retry instead of calling the admin a non-admin", async () => {
		roleFails = true;
		render(<ProjectTagSettings projectId="p1" workspaceSlug="ws" />);
		expect(
			(await screen.findByRole("alert")).textContent?.includes(
				"Couldn't check whether you can change tags."
			)
		).toBe(true);
		expect(screen.queryByText("Only project admins can change tags.")).toBeNull();
		roleFails = false;
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByRole("button", { name: "Edit tag bug" })).toBeTruthy();
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

describe("ProjectTagSettings against a list that changed elsewhere", () => {
	it("asks before merging into a tag created after the list loaded", async () => {
		await renderAdmin();
		tags.push({ id: "t9", name: "defect", color: "#46a758", usageCount: 2 });
		tags[0] = { ...tags[0], usageCount: 4 };
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.input(screen.getByRole("textbox", { name: "Tag name" }), {
			target: { value: "defect" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(
			await screen.findByText(
				"“defect” already exists. Merging moves 4 issues from “bug” to “defect” and deletes “bug”."
			)
		).toBeTruthy();
		expect(calls).toEqual([]);
		expect(await screen.findByText("defect", { selector: "li span[title]" })).toBeTruthy();
	});

	it("re-checks for a merge when the server answers a rename with 409", async () => {
		await renderAdmin();
		respond = (call) => {
			if (call.method !== "PATCH") return undefined;
			respond = null;
			tags.push({ id: "t9", name: "defect", color: "#46a758", usageCount: 2 });
			return json(409, {
				error: 'A tag "defect" was just created in this project; retry to merge',
			});
		};
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.input(screen.getByRole("textbox", { name: "Tag name" }), {
			target: { value: "defect" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(
			await screen.findByText(/“defect” already exists\. Merging moves 3 issues/)
		).toBeTruthy();
		expect(calls).toHaveLength(1);

		fireEvent.click(screen.getByRole("button", { name: "Merge into “defect”" }));
		await waitFor(() => expect(calls).toHaveLength(2));
		expect(calls[1]).toEqual({
			method: "PATCH",
			url: "/api/projects/p1/tags/t1",
			body: { name: "defect" },
		});
	});

	it("calls a rename the server merged a merge", async () => {
		await renderAdmin();
		respond = (call) =>
			call.method === "PATCH"
				? json(200, { id: "t9", name: "defect", color: "#46a758", usageCount: 5, mergedFrom: "t1" })
				: undefined;
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.input(screen.getByRole("textbox", { name: "Tag name" }), {
			target: { value: "defect" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toBe("Merged “bug” into “defect”.")
		);
	});

	it("drops a tag deleted elsewhere when its delete comes back 404", async () => {
		await renderAdmin();
		failWith = { status: 404, error: "Tag not found" };
		fireEvent.click(screen.getByRole("button", { name: "Delete tag bug" }));
		tags = tags.filter((t) => t.id !== "t1");
		fireEvent.click(screen.getByRole("button", { name: "Delete tag" }));
		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toBe("“bug” was already deleted.")
		);
		await waitFor(() =>
			expect(screen.queryByText("bug", { selector: "li span[title]" })).toBeNull()
		);
		expect(screen.queryByRole("button", { name: "Edit tag bug" })).toBeNull();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("drops a tag deleted elsewhere when its edit comes back 404", async () => {
		await renderAdmin();
		failWith = { status: 404, error: "Tag not found" };
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.click(screen.getByRole("button", { name: "Colour Purple" }));
		tags = tags.filter((t) => t.id !== "t1");
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toBe("“bug” no longer exists.")
		);
		await waitFor(() =>
			expect(screen.queryByText("bug", { selector: "li span[title]" })).toBeNull()
		);
		expect(screen.queryByRole("button", { name: "Edit tag bug" })).toBeNull();
	});

	it("reloads the list when an add is refused as a duplicate", async () => {
		await renderAdmin();
		failWith = { status: 409, error: 'The project already has a tag "docs"' };
		tags.push({ id: "t9", name: "docs", color: "#46a758", usageCount: 0 });
		fireEvent.input(screen.getByRole("textbox", { name: "New tag name" }), {
			target: { value: "docs" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
		expect(await screen.findByText("docs", { selector: "li span[title]" })).toBeTruthy();
	});
});

describe("ProjectTagSettings focus and Escape", () => {
	function holdNext(method: string, outcome: "fail" | "ok" = "fail") {
		let release: () => void = () => {};
		respond = (call) => {
			if (call.method !== method) return undefined;
			respond = null;
			return new Promise((resolve) => {
				release = () =>
					resolve(
						outcome === "ok"
							? { ok: true, status: 200, json: async () => ({ ok: true }) }
							: {
									ok: false,
									status: 403,
									json: async () => ({
										error: "Managing a project's tags needs admin on the project",
									}),
								}
					);
			});
		};
		return () => release();
	}

	function watchDialogEscape() {
		const dialogEscape = vi.fn();
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !e.defaultPrevented) dialogEscape();
		};
		document.addEventListener("keydown", onKey);
		return { dialogEscape, stop: () => document.removeEventListener("keydown", onKey) };
	}

	async function releaseAndSettle(release: () => void) {
		vi.useFakeTimers();
		try {
			release();
			await vi.runAllTimersAsync();
		} finally {
			vi.useRealTimers();
		}
	}

	async function editOtherRow(name: string) {
		fireEvent.click(screen.getByRole("button", { name: `Edit tag ${name}` }));
		const input = within(screen.getByRole("form", { name: `Edit tag ${name}` })).getByRole(
			"textbox",
			{ name: "Tag name" }
		);
		await waitFor(() => expect(document.activeElement).toBe(input));
		return input;
	}

	it("leaves focus in another row's edit when a save finishes", async () => {
		await renderAdmin();
		const release = holdNext("PATCH", "ok");
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.click(screen.getByRole("button", { name: "Colour Purple" }));
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await screen.findByRole("button", { name: "Saving…" });
		const other = await editOtherRow("Frontend");
		release();
		await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved “bug”."));
		expect(document.activeElement).toBe(other);
	});

	it("leaves focus in another row's edit when a delete finishes", async () => {
		await renderAdmin();
		const release = holdNext("DELETE", "ok");
		fireEvent.click(screen.getByRole("button", { name: "Delete tag bug" }));
		fireEvent.click(screen.getByRole("button", { name: "Delete tag" }));
		await screen.findByRole("button", { name: "Deleting…" });
		const other = await editOtherRow("Frontend");
		tags = tags.filter((t) => t.id !== "t1");
		release();
		await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Deleted “bug”."));
		expect(document.activeElement).toBe(other);
	});

	it("leaves focus in another row's edit when a save fails", async () => {
		await renderAdmin();
		const release = holdNext("PATCH");
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.click(screen.getByRole("button", { name: "Colour Purple" }));
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await screen.findByRole("button", { name: "Saving…" });
		const other = await editOtherRow("Frontend");
		await releaseAndSettle(release);
		expect(screen.getByRole("alert")).toBeTruthy();
		expect(
			within(screen.getByRole("form", { name: "Edit tag bug" })).getByRole("button", {
				name: "Save",
			})
		).toBeTruthy();
		expect(document.activeElement).toBe(other);
	});

	it("leaves focus in another row's edit when a delete fails", async () => {
		await renderAdmin();
		const release = holdNext("DELETE");
		fireEvent.click(screen.getByRole("button", { name: "Delete tag bug" }));
		fireEvent.click(screen.getByRole("button", { name: "Delete tag" }));
		await screen.findByRole("button", { name: "Deleting…" });
		const other = await editOtherRow("Frontend");
		await releaseAndSettle(release);
		expect(screen.getByRole("alert")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Delete tag" })).toBeTruthy();
		expect(document.activeElement).toBe(other);
	});

	it("leaves focus in a row's edit when an add finishes", async () => {
		await renderAdmin();
		const release = holdNext("POST", "ok");
		fireEvent.input(screen.getByRole("textbox", { name: "New tag name" }), {
			target: { value: "urgent" },
		});
		tags.push({ id: "t3", name: "urgent", color: "#46a758", usageCount: 0 });
		fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
		await screen.findByRole("button", { name: "Adding…" });
		const other = await editOtherRow("bug");
		await releaseAndSettle(release);
		await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Added “urgent”."));
		expect(document.activeElement).toBe(other);
	});

	it("keeps Escape from closing the dialog while an add is in flight", async () => {
		await renderAdmin();
		const release = holdNext("POST", "ok");
		const { dialogEscape, stop } = watchDialogEscape();
		try {
			fireEvent.input(screen.getByRole("textbox", { name: "New tag name" }), {
				target: { value: "urgent" },
			});
			fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
			await screen.findByRole("button", { name: "Adding…" });
			fireEvent.keyDown(document.body, { key: "Escape" });
			expect(dialogEscape).not.toHaveBeenCalled();
			release();
			await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Added “urgent”."));
		} finally {
			stop();
		}
	});

	it("keeps Escape from closing the dialog while a save is in flight", async () => {
		await renderAdmin();
		const release = holdNext("PATCH");
		const { dialogEscape, stop } = watchDialogEscape();
		try {
			fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
			fireEvent.click(screen.getByRole("button", { name: "Colour Purple" }));
			fireEvent.click(screen.getByRole("button", { name: "Save" }));
			await screen.findByRole("button", { name: "Saving…" });
			fireEvent.keyDown(document.body, { key: "Escape" });
			expect(dialogEscape).not.toHaveBeenCalled();
			release();
			await screen.findByRole("alert");
		} finally {
			stop();
		}
	});

	function dropFocusLikeABrowser() {
		const heading = screen.getByRole("heading", { name: "Tags" });
		heading.focus();
		heading.blur();
		expect(document.activeElement).toBe(document.body);
	}

	it("puts focus back in the name field after a failed save", async () => {
		await renderAdmin();
		const release = holdNext("PATCH");
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.click(screen.getByRole("button", { name: "Colour Purple" }));
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await screen.findByRole("button", { name: "Saving…" });
		dropFocusLikeABrowser();
		release();
		await screen.findByRole("alert");
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Tag name" }))
		);
	});

	it("puts focus back on the delete prompt after a failed delete", async () => {
		await renderAdmin();
		const release = holdNext("DELETE");
		fireEvent.click(screen.getByRole("button", { name: "Delete tag bug" }));
		fireEvent.click(screen.getByRole("button", { name: "Delete tag" }));
		await screen.findByRole("button", { name: "Deleting…" });
		dropFocusLikeABrowser();
		release();
		await screen.findByRole("alert");
		const group = screen.getByRole("dialog", { name: "Delete tag bug" });
		await waitFor(() => expect(group.contains(document.activeElement)).toBe(true));
	});

	it("keeps Escape from closing the dialog while a delete is in flight", async () => {
		await renderAdmin();
		let finish: (value: unknown) => void = () => {};
		respond = (call) =>
			call.method === "DELETE"
				? new Promise((resolve) => {
						finish = resolve;
					})
				: undefined;
		const dialogEscape = vi.fn();
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !e.defaultPrevented) dialogEscape();
		};
		document.addEventListener("keydown", onKey);
		try {
			fireEvent.click(screen.getByRole("button", { name: "Delete tag bug" }));
			fireEvent.click(screen.getByRole("button", { name: "Delete tag" }));
			await screen.findByRole("button", { name: "Deleting…" });
			fireEvent.keyDown(document.body, { key: "Escape" });
			expect(dialogEscape).not.toHaveBeenCalled();
			tags = tags.filter((t) => t.id !== "t1");
			finish({ ok: true, status: 200, json: async () => ({ ok: true }) });
			await waitFor(() => expect(screen.queryByText("bug")).toBeNull());
		} finally {
			document.removeEventListener("keydown", onKey);
		}
	});
});

describe("ProjectTagSettings across reloads", () => {
	it("keeps an edit in progress in one row when another tag is added", async () => {
		await renderAdmin();
		fireEvent.click(screen.getByRole("button", { name: "Edit tag Frontend" }));
		fireEvent.input(screen.getByRole("textbox", { name: "Tag name" }), {
			target: { value: "Front end" },
		});
		fireEvent.input(screen.getByRole("textbox", { name: "New tag name" }), {
			target: { value: "urgent" },
		});
		tags.push({ id: "t3", name: "urgent", color: "#46a758", usageCount: 0 });
		fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
		expect(await screen.findByText("urgent", { selector: "li span[title]" })).toBeTruthy();
		expect((screen.getByRole("textbox", { name: "Tag name" }) as HTMLInputElement).value).toBe(
			"Front end"
		);
	});

	it("clears the last notice when the next action starts", async () => {
		await renderAdmin();
		fireEvent.input(screen.getByRole("textbox", { name: "New tag name" }), {
			target: { value: "urgent" },
		});
		tags.push({ id: "t3", name: "urgent", color: "#46a758", usageCount: 0 });
		fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
		await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Added “urgent”."));
		fireEvent.click(await screen.findByRole("button", { name: "Edit tag bug" }));
		expect(screen.getByRole("status").textContent).toBe("");
	});

	it("clears the last notice when the next add starts", async () => {
		await renderAdmin();
		const input = screen.getByRole("textbox", { name: "New tag name" });
		fireEvent.input(input, { target: { value: "urgent" } });
		tags.push({ id: "t3", name: "urgent", color: "#46a758", usageCount: 0 });
		fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
		await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Added “urgent”."));
		failWith = { status: 409, error: 'The project already has a tag "urgent"' };
		fireEvent.input(input, { target: { value: "urgent" } });
		fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
		expect(screen.getByRole("status").textContent).toBe("");
		await screen.findByRole("alert");
	});

	it("reloads the list when a save is refused with 409", async () => {
		await renderAdmin();
		failWith = { status: 409, error: "The tag changed; reload and try again" };
		tags.push({ id: "t9", name: "docs", color: "#46a758", usageCount: 0 });
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.click(screen.getByRole("button", { name: "Colour Purple" }));
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect((await screen.findByRole("alert")).textContent).toBe(
			"The tag changed; reload and try again"
		);
		expect(await screen.findByText("docs", { selector: "li span[title]" })).toBeTruthy();
	});

	it("says in the merge prompt that the kept tag takes the new colour", async () => {
		await renderAdmin();
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		fireEvent.input(screen.getByRole("textbox", { name: "Tag name" }), {
			target: { value: "Frontend" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Colour Purple" }));
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(
			await screen.findByText(
				"“Frontend” already exists. Merging moves 3 issues from “bug” to “Frontend”, sets its colour to Purple and deletes “bug”."
			)
		).toBeTruthy();
	});

	it("gives each colour swatch a phone-sized tap target", async () => {
		await renderAdmin();
		fireEvent.click(screen.getByRole("button", { name: "Edit tag bug" }));
		const swatch = screen.getByRole("button", { name: "Colour Red" });
		expect(swatch.classList.contains("h-11")).toBe(true);
	});
});
