import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { fakeSprintApi, makeField } from "../test/sprint-api";
import SprintFieldSettings, { fieldKey } from "./SprintFieldSettings";

const squad = makeField({
	id: "f1",
	key: "squad",
	label: "Squad",
	type: "select",
	options: ["Red", "Blue"],
	sprintCount: 2,
});
const own = makeField({ id: "f2", key: "note", label: "Note", projectId: "p1" });

afterEach(cleanup);

function open(search = "", opts: Parameters<typeof fakeSprintApi>[1] = {}) {
	history.replaceState(null, "", `/settings/sprint-fields${search}`);
	const api = fakeSprintApi([], { fields: [squad, own], role: "admin", ...opts });
	render(<SprintFieldSettings workspaceSlug="acme" />);
	return api;
}

const button = (name: string) => screen.findByRole("button", { name });
const headings = () => screen.queryAllByRole("heading", { level: 2 }).map((h) => h.textContent);
const dialog = () => screen.getByRole("dialog");

describe("fieldKey", () => {
	it("makes a valid, unused key from any label", () => {
		expect(fieldKey("Équipe A!", [])).toBe("equipe_a");
		expect(fieldKey("2nd reviewer", [])).toBe("field_2nd_reviewer");
		expect(fieldKey("日本", ["field"])).toBe("field_2");
	});
});

describe("SprintFieldSettings", () => {
	it("shows the workspace's fields, and a project's for a project address", async () => {
		open();
		await button("Rename Squad");
		expect(headings()).toEqual(["SquadChoice list"]);
		cleanup();
		open("?project=PROJ");
		await button("Rename Note");
		expect(headings()).toEqual(["NoteText"]);
		expect(screen.getByText(/Workspace fields also apply to this project: Squad/)).toBeTruthy();
	});

	it("adds a choice list to the chosen project", async () => {
		const api = open("?project=PROJ");
		await button("Rename Note");
		fireEvent.click(await button("Add field"));
		fireEvent.input(within(dialog()).getByLabelText(/^Name/), { target: { value: "Area" } });
		fireEvent.input(within(dialog()).getByLabelText(/^Options/), {
			target: { value: " Web \n\nAPI\nWeb" },
		});
		fireEvent.click(within(dialog()).getByRole("button", { name: "Create" }));
		await waitFor(() => expect(api.writes()).toHaveLength(1));
		expect(api.writes()[0].body).toEqual({
			label: "Area",
			type: "select",
			options: ["Web", "API"],
			key: "area",
			appliesTo: "sprint",
			projectId: "p1",
		});
	});

	it("adds, renames and removes options", async () => {
		const api = open();
		fireEvent.input(await screen.findByLabelText("New option for Squad"), {
			target: { value: "Green" },
		});
		fireEvent.click(await button("Add option"));
		await waitFor(() => expect(api.writes()).toHaveLength(1));
		fireEvent.click(await button("Rename Red"));
		fireEvent.input(within(dialog()).getByLabelText(/^Name/), { target: { value: "Rose" } });
		fireEvent.click(within(dialog()).getByRole("button", { name: "Save" }));
		await waitFor(() => expect(api.writes()).toHaveLength(2));
		fireEvent.click(await button("Remove Blue"));
		await waitFor(() => expect(api.writes()).toHaveLength(3));
		expect(api.writes().map((c) => c.body)).toEqual([
			{ options: ["Red", "Blue", "Green"] },
			{ renameOption: { from: "Red", to: "Rose" } },
			{ options: ["Red"] },
		]);
	});

	it("explains why an option in use can't be removed", async () => {
		open("", { fail: { PATCH: { status: 409, error: "Sprints still use 'Red'" } } });
		fireEvent.click(await button("Remove Red"));
		expect((await screen.findByRole("alert")).textContent).toBe(
			"Sprints still use “Red”. Change those sprints first, or rename the option."
		);
	});

	it("says how many sprints lose a value before deleting", async () => {
		const api = open();
		fireEvent.click(await button("Delete Squad"));
		expect(await screen.findByText("2 sprints will lose their value.")).toBeTruthy();
		expect(api.writes()).toHaveLength(0);
		fireEvent.click(await button("Delete field"));
		await waitFor(() => expect(api.writes().map((c) => c.method)).toEqual(["DELETE"]));
	});

	it("gives everyone else no controls", async () => {
		open("", { role: "member" });
		expect(await screen.findByText(/Only workspace owners and admins/)).toBeTruthy();
		expect(screen.queryByRole("button", { name: /Add|Rename|Remove|Delete/ })).toBeNull();
	});
});
