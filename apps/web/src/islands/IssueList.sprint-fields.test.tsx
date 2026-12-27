import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeSprintApi, makeField, makeSprint } from "../test/sprint-api";
import IssueList from "./IssueList";

const squad = makeField({ key: "squad", label: "Squad", type: "select", options: ["Red", "Blue"] });
const area = makeField({ key: "area", label: "Area", type: "select", options: ["Web", "API"] });

const values = (squadValue: string, areaValue: string) => [
	{ key: "squad", label: "Squad", type: "select", value: squadValue },
	{ key: "area", label: "Area", type: "select", value: areaValue },
];

const SPRINTS = [
	makeSprint({ id: "s1", name: "Red web", status: "active", customFields: values("Red", "Web") }),
	makeSprint({ id: "s2", name: "Blue web", status: "active", customFields: values("Blue", "Web") }),
	makeSprint({ id: "s3", name: "Blue api", status: "active", customFields: values("Blue", "API") }),
	makeSprint({ id: "s4", name: "Red api", status: "planned", customFields: values("Red", "API") }),
];

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function open(search: string, opts: Parameters<typeof fakeSprintApi>[1] = {}) {
	history.replaceState(null, "", `/issues?project=PROJ${search}`);
	const api = fakeSprintApi(SPRINTS, { fields: [squad, area], ...opts });
	render(<IssueList workspaceSlug="acme" />);
	return api;
}

const dropdown = (name: string) => screen.findByRole("combobox", { name });
const address = () => Object.fromEntries(new URLSearchParams(window.location.search));

async function choose(name: string, option: RegExp) {
	fireEvent.click(await dropdown(name));
	fireEvent.click(await screen.findByRole("option", { name: option }));
}

async function shows(name: string, text: string) {
	await waitFor(async () => expect((await dropdown(name)).textContent).toContain(text));
}

async function offered() {
	fireEvent.click(await dropdown("Sprint"));
	const names = screen.getAllByRole("option").map((o) => o.textContent ?? "");
	fireEvent.keyDown(await dropdown("Sprint"), { key: "Escape" });
	return names;
}

const listCalls = (calls: Array<{ url: string }>) =>
	calls.filter((c) => c.url.includes("/api/issues?") && c.url.includes("sprintId="));

describe("the board's sprint switcher", () => {
	it("groups sprints by status, each showing its values", async () => {
		open("&sprintId=s1");
		await shows("Sprint", "Red web");
		fireEvent.click(await dropdown("Sprint"));
		const planned = await screen.findByRole("group", { name: "Planned" });
		expect(within(planned).getByRole("option").textContent).toContain("Squad: Red · Area: API");
		expect(
			within(screen.getByRole("group", { name: "Active" })).getAllByRole("option").length
		).toBe(3);
	});

	it("opens the first matching active sprint and offers only matching ones", async () => {
		open("&sprintId=s1");
		await choose("Squad", /Blue/);
		await shows("Sprint", "Blue web");
		expect(address()).toMatchObject({ sprintId: "s2", "field.squad": "Blue" });
		expect((await offered()).map((n) => n.split("Squad")[0])).toEqual(["Blue web", "Blue api"]);
	});

	it("combines choices", async () => {
		open("&sprintId=s1");
		await choose("Squad", /Blue/);
		await choose("Area", /API/);
		await shows("Sprint", "Blue api");
		expect(address()).toMatchObject({
			sprintId: "s3",
			"field.squad": "Blue",
			"field.area": "API",
		});
		expect(await offered()).toHaveLength(1);
	});

	it("keeps the open sprint when a choice goes back to All", async () => {
		open("&sprintId=s3&field.squad=Blue&field.area=API");
		await shows("Sprint", "Blue api");
		await choose("Area", /All/);
		expect(address()).toMatchObject({ sprintId: "s3", "field.squad": "Blue" });
		expect(address()["field.area"]).toBeUndefined();
	});

	it("says when no active sprint matches, and shows none of the old sprint", async () => {
		const api = open("&sprintId=s1");
		await choose("Area", /API/);
		await shows("Sprint", "Blue api");
		await choose("Squad", /Red/);
		expect(await screen.findByRole("status")).toHaveProperty(
			"textContent",
			"No active sprint matches Squad: Red, Area: API. Choose another matching sprint from the list."
		);
		expect((await dropdown("Sprint")).textContent).toContain("Choose a sprint");
		expect(address().sprintId).toBeUndefined();
		expect(screen.queryByRole("button", { name: "Copy link to sprint Blue api" })).toBeNull();
		await waitFor(() =>
			expect(listCalls(api.calls).at(-1)?.url).toContain("00000000-0000-0000-0000-000000000000")
		);
		expect(await offered()).toEqual([expect.stringContaining("Red api")]);
	});

	it("pushes a history entry for a pick, keeping the router's state", async () => {
		open("&sprintId=s1");
		history.replaceState({ index: 4 }, "", window.location.href);
		await shows("Sprint", "Red web");
		const before = history.length;
		await choose("Sprint", /Blue api/);
		expect(history.length).toBe(before + 1);
		expect(history.state).toEqual({ index: 4 });
		expect(address().sprintId).toBe("s3");
	});

	it("opens the first match for an address with choices and no sprint", async () => {
		open("&field.squad=Blue");
		await shows("Sprint", "Blue web");
		await waitFor(() => expect(address().sprintId).toBe("s2"));
	});

	it("drops unknown fields, options and choices the addressed sprint doesn't match", async () => {
		open("&sprintId=s1&field.gone=x&field.squad=Blue&field.area=Web");
		await waitFor(() => expect(address()["field.squad"]).toBeUndefined());
		expect(address()["field.gone"]).toBeUndefined();
		expect(address()).toMatchObject({ sprintId: "s1", "field.area": "Web" });
		await shows("Sprint", "Red web");
	});

	it("lets go of a deleted sprint in the address", async () => {
		open("&sprintId=nope");
		await waitFor(() => expect(address().sprintId).toBeUndefined());
		expect((await dropdown("Filter by sprint")).textContent).toContain("All sprints");
		expect(screen.queryByRole("combobox", { name: "Sprint" })).toBeNull();
	});

	it("has one sprint control: the toolbar's gives way to the banner's", async () => {
		open("");
		await choose("Filter by sprint", /Blue web/);
		await shows("Sprint", "Blue web");
		expect(screen.queryByRole("combobox", { name: "Filter by sprint" })).toBeNull();
		await waitFor(async () => expect(document.activeElement).toBe(await dropdown("Sprint")));
	});

	it("shows a person's name for a user field", async () => {
		const lead = makeField({ key: "lead", label: "Lead", type: "user" });
		history.replaceState(null, "", "/issues?project=PROJ&sprintId=s1");
		fakeSprintApi(
			[
				makeSprint({
					customFields: [{ key: "lead", label: "Lead", type: "user", value: "u1" }],
				}),
			],
			{ fields: [lead], members: [{ id: "u1", name: "Sam Lee", email: "sam@example.com" }] }
		);
		render(<IssueList workspaceSlug="acme" />);
		expect(await screen.findByText("Lead: Sam Lee")).toBeTruthy();
	});

	it("gives a reader the dropdowns and values but no edit controls", async () => {
		const api = open("&sprintId=s1", { canWrite: false });
		await shows("Sprint", "Red web");
		await dropdown("Squad");
		await waitFor(() => expect(api.calls.some((c) => c.url.includes("writable=true"))).toBe(true));
		const banner = screen.getByTestId("sprint-banner");
		expect(within(banner).getByText("Squad: Red")).toBeTruthy();
		expect(within(banner).queryByRole("button", { name: /Edit|Delete|Start|Complete/ })).toBeNull();
	});

	it("shows only the sprint dropdown for a project with no sprint fields", async () => {
		open("&sprintId=s1", { fields: [] });
		await shows("Sprint", "Red web");
		const banner = screen.getByTestId("sprint-banner");
		expect(within(banner).getAllByRole("combobox")).toHaveLength(1);
	});
});
