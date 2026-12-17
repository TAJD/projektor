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
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: unknown, opts?: RequestInit) => {
			const u = String(url);
			const method = opts?.method ?? "GET";
			if (u.includes("/projects?writable=true")) {
				return json(200, role ? [{ id: "p1", role }] : []);
			}
			if (method === "GET" && u.endsWith("/api/projects/p1/tags")) {
				return json(200, { items: tags.map((t) => ({ ...t })) });
			}
			calls.push({ method, url: u, body: opts?.body ? JSON.parse(String(opts.body)) : undefined });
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
		const group = screen.getByRole("group", { name: "Delete tag bug" });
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
});
