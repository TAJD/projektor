import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { __resetProjectStoreForTests } from "../lib/project-context";
import { fakeSprintApi, makeField, makeSprint } from "../test/sprint-api";
import SprintManager from "./SprintManager";

const squad = makeField({ key: "squad", label: "Squad", type: "select", options: ["Red", "Blue"] });
const own = makeField({
	key: "squad",
	label: "Crew",
	type: "select",
	options: ["Gold"],
	projectId: "p1",
});
const FIELDS = [
	squad,
	makeField({ key: "note", label: "Note" }),
	makeField({ key: "size", label: "Size", type: "number" }),
	makeField({ key: "review", label: "Review", type: "date" }),
	makeField({ key: "lead", label: "Lead", type: "user" }),
];
const MEMBERS = [{ id: "u1", name: "Sam Lee", email: "sam@example.com" }];

const squadValue = (value: string) => [{ key: "squad", label: "Squad", type: "select", value }];

afterEach(() => {
	cleanup();
	__resetProjectStoreForTests();
});

function open(search: string, sprints = [makeSprint()], opts = {}) {
	history.replaceState(null, "", `/sprints?projectId=p1${search}`);
	const api = fakeSprintApi(sprints, { fields: FIELDS, members: MEMBERS, ...opts });
	render(<SprintManager workspaceSlug="acme" />);
	return api;
}

const combobox = (name: string) => screen.findByRole("combobox", { name });
const names = () =>
	screen.queryAllByTestId("sprint-row").map((r) => r.querySelector("a")?.textContent);
const address = () => new URLSearchParams(window.location.search);

async function choose(name: string, option: string) {
	fireEvent.click(await combobox(name));
	fireEvent.click(await screen.findByRole("option", { name: option }));
}

const TWO = [
	makeSprint({ id: "s1", name: "Alpha", customFields: squadValue("Red") }),
	makeSprint({ id: "s2", name: "Beta", customFields: squadValue("Blue") }),
];

describe("sprint fields on the sprints page", () => {
	it("narrows the list and keeps the choice in the address", async () => {
		open("", TWO);
		await choose("Squad", "Blue");
		expect(names()).toEqual(["Beta"]);
		expect(address().get("field.squad")).toBe("Blue");
		await choose("Squad", "All");
		expect(names()).toEqual(["Alpha", "Beta"]);
		expect(address().has("field.squad")).toBe(false);
	});

	it("applies the address, and ignores what it names that doesn't exist", async () => {
		open("&field.squad=Red&field.gone=x", TWO);
		await waitFor(() => expect(address().has("field.gone")).toBe(false));
		expect(names()).toEqual(["Alpha"]);
		expect(address().get("projectId")).toBe("p1");
	});

	it("says when nothing matches", async () => {
		open("&field.squad=Blue", [TWO[0]]);
		expect(await screen.findByText("No sprints match these choices.")).toBeTruthy();
	});

	it("offers the project's field instead of a workspace one with the same key", async () => {
		open("", TWO, { fields: [squad, own] });
		fireEvent.click(await combobox("Crew"));
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["All", "Gold"]);
		expect(screen.queryByRole("combobox", { name: "Squad" })).toBeNull();
	});

	it("shows nothing extra for a project with no sprint fields", async () => {
		open("", TWO, { fields: [] });
		await screen.findByText("Alpha");
		expect(screen.queryByRole("combobox")).toBeNull();
	});

	it("links admins, and only admins, to the field settings", async () => {
		open("", TWO, { role: "admin" });
		const link = await screen.findByRole("link", { name: "Manage sprint fields" });
		expect(link.getAttribute("href")).toBe("/settings/sprint-fields?project=PROJ");
	});

	it("shows values to a reader, with no edit controls", async () => {
		const api = open("", TWO, { canWrite: false });
		expect(await screen.findByText("Squad: Red")).toBeTruthy();
		await waitFor(() => expect(api.calls.some((c) => c.url.includes("writable=true"))).toBe(true));
		expect(screen.queryByRole("button", { name: /Edit|Delete|New sprint/ })).toBeNull();
		expect(screen.queryByRole("link", { name: "Manage sprint fields" })).toBeNull();
	});
});

async function openDialog(button: string) {
	fireEvent.click(await screen.findByRole("button", { name: button }));
	const dialog = await screen.findByRole("dialog");
	await within(dialog).findByLabelText("Note");
	return dialog;
}

const type = (dialog: HTMLElement, label: string | RegExp, value: string) =>
	fireEvent.input(within(dialog).getByLabelText(label), { target: { value } });

async function pick(dialog: HTMLElement, name: string, option: string) {
	fireEvent.click(within(dialog).getByRole("combobox", { name }));
	fireEvent.click(await screen.findByRole("option", { name: option }));
}

describe("sprint fields on the sprint form", () => {
	it("sends every type of value on create", async () => {
		const api = open("");
		const dialog = await openDialog("New sprint");
		type(dialog, /^Name/, "Next");
		await pick(dialog, "Squad", "Blue");
		type(dialog, "Note", "hello");
		type(dialog, "Size", "3.5");
		type(dialog, "Review", "2027-01-15");
		await waitFor(async () => {
			fireEvent.click(within(dialog).getByRole("combobox", { name: "Lead" }));
			expect(screen.getByRole("option", { name: "Sam Lee" })).toBeTruthy();
		});
		fireEvent.click(screen.getByRole("option", { name: "Sam Lee" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "Create sprint" }));
		await waitFor(() => expect(api.writes()).toHaveLength(1));
		expect(api.writes()[0].body?.customFields).toEqual({
			squad: "Blue",
			note: "hello",
			size: "3.5",
			review: "2027-01-15",
			lead: "u1",
		});
	});

	const filled = makeSprint({
		customFields: [
			...squadValue("Red"),
			{ key: "note", label: "Note", type: "text", value: "old" },
		],
	});

	it("sends only what changed, and clears an emptied control", async () => {
		const api = open("", [filled]);
		const dialog = await openDialog("Edit sprint Sprint 1");
		await pick(dialog, "Squad", "Not set");
		type(dialog, "Note", "");
		fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
		await waitFor(() => expect(api.writes()).toHaveLength(1));
		expect(api.writes()[0].body).toEqual({ customFields: { squad: null, note: null } });
	});

	it("keeps what was typed when the save fails", async () => {
		open("", [filled], { fail: { PATCH: { status: 500 } } });
		const dialog = await openDialog("Edit sprint Sprint 1");
		type(dialog, "Note", "new words");
		fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
		await within(dialog).findByRole("alert");
		expect((within(dialog).getByLabelText("Note") as HTMLInputElement).value).toBe("new words");
	});
});
