import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __resetProjectStoreForTests } from "../lib/project-context";
import { fakeSprintApi, makeSprint } from "../test/sprint-api";
import SprintManager from "./SprintManager";

const MESSAGE = "End date can't be before the start date";
const ORIGINAL_TZ = process.env.TZ;

beforeEach(() => {
	__resetProjectStoreForTests();
	history.replaceState(null, "", "?projectId=p1");
});

afterEach(() => {
	process.env.TZ = ORIGINAL_TZ;
	history.replaceState(null, "", "/");
});

const button = (name: string | RegExp) => screen.findByRole("button", { name });
const rows = () => screen.getAllByTestId("sprint-row");
const type = (label: RegExp, value: string) =>
	fireEvent.input(screen.getByLabelText(label), { target: { value } });
const submit = () => {
	const form = screen.getByRole("dialog").querySelector("form");
	if (!form) throw new Error("no form in the dialog");
	fireEvent.submit(form);
};
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

describe("SprintManager: create and edit", () => {
	it("creates through the dialog, focusing Name and returning focus to the trigger", async () => {
		const api = fakeSprintApi([]);
		render(<SprintManager />);
		const trigger = await button(/New sprint/);
		trigger.focus();
		fireEvent.click(trigger);

		await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Name/)));
		const fields = [...screen.getByRole("dialog").querySelectorAll("input")];
		expect(fields.map((f) => f.id)).toEqual([
			"sprint-name",
			"sprint-goal",
			"sprint-start",
			"sprint-end",
		]);
		expect(fields[0].maxLength).toBe(255);
		expect(fields[1].maxLength).toBe(2000);

		type(/Name/, " Sprint 2 ");
		submit();
		await closed();
		expect(api.writes()[0].body).toEqual({ name: "Sprint 2", projectId: "p1" });
		expect(await screen.findByRole("link", { name: "Sprint 2" })).toBeTruthy();
		await waitFor(() => expect(document.activeElement).toBe(trigger));
	});

	it("edits from the list, sending only what changed, and keeps focus on the trigger", async () => {
		// Set elsewhere at UTC midnight: resending it from the date input would move it.
		process.env.TZ = "America/Los_Angeles";
		const start = Date.UTC(2026, 11, 30) / 1000;
		const api = fakeSprintApi([makeSprint({ startDate: start })]);
		render(<SprintManager />);
		const trigger = await button("Edit sprint Sprint 1");
		trigger.focus();
		fireEvent.click(trigger);
		type(/Name/, "Renamed");
		submit();
		await closed();

		expect(api.writes()).toEqual([
			{ method: "PATCH", url: "/api/sprints/s1", body: { name: "Renamed" } },
		]);
		expect(await screen.findByRole("link", { name: "Renamed" })).toBeTruthy();
		expect(document.activeElement).toBe(await button("Edit sprint Renamed"));
	});

	it("links the name to the sprint's board", async () => {
		fakeSprintApi([makeSprint()]);
		render(<SprintManager />);
		const link = await screen.findByRole("link", { name: "Sprint 1" });
		expect(link.getAttribute("href")).toBe("/projects/PROJ/sprints/1/sprint-1");
	});

	it("shows the saved day west of UTC", async () => {
		process.env.TZ = "America/Los_Angeles";
		expect(new Date(2026, 11, 30).getTimezoneOffset()).toBe(480);
		fakeSprintApi([makeSprint()]);
		render(<SprintManager />);
		fireEvent.click(await button("Edit sprint Sprint 1"));
		type(/Start date/, "2026-12-30");
		submit();
		await closed();
		expect((await screen.findByTestId("sprint-dates")).textContent).toContain("Dec 30, 2026");

		fireEvent.click(await button("Edit sprint Sprint 1"));
		expect((screen.getByLabelText(/Start date/) as HTMLInputElement).value).toBe("2026-12-30");
	});

	it("shows the date order message beside End date and sends nothing", async () => {
		const api = fakeSprintApi([makeSprint()]);
		render(<SprintManager />);
		fireEvent.click(await button("Edit sprint Sprint 1"));
		type(/Start date/, "2026-12-30");
		type(/End date/, "2026-12-20");

		const end = screen.getByLabelText(/End date/);
		expect(end.getAttribute("aria-invalid")).toBe("true");
		expect(within(end.parentElement as HTMLElement).getByRole("alert").textContent).toBe(MESSAGE);
		submit();
		expect(api.writes()).toEqual([]);

		type(/End date/, "2026-12-30");
		expect(screen.queryByText(MESSAGE)).toBeNull();
		submit();
		await closed();
	});

	it("lets a sprint with a bad stored pair be renamed", async () => {
		const api = fakeSprintApi([
			makeSprint({
				startDate: new Date(2026, 11, 30).getTime() / 1000,
				endDate: new Date(2026, 11, 20).getTime() / 1000,
			}),
		]);
		render(<SprintManager />);
		fireEvent.click(await button("Edit sprint Sprint 1"));
		expect(screen.queryByText(MESSAGE)).toBeNull();
		type(/Name/, "Renamed");
		submit();
		await closed();
		expect(api.writes()[0].body).toEqual({ name: "Renamed" });
	});

	it("puts the server's date order refusal beside End date", async () => {
		fakeSprintApi([makeSprint()], {
			fail: { PATCH: { status: 400, error: { formErrors: [MESSAGE] } } },
		});
		render(<SprintManager />);
		fireEvent.click(await button("Edit sprint Sprint 1"));
		type(/End date/, "2026-12-20");
		submit();
		const end = screen.getByLabelText(/End date/);
		await waitFor(() => expect(end.getAttribute("aria-invalid")).toBe("true"));
		expect(within(end.parentElement as HTMLElement).getByRole("alert").textContent).toBe(MESSAGE);
	});

	it.each([
		["create", /New sprint/, "POST"],
		["edit", "Edit sprint Sprint 1", "PATCH"],
	])("keeps the form open and reports a failed %s", async (_, trigger, method) => {
		fakeSprintApi([makeSprint()], { fail: { [method]: { status: 500 } } });
		render(<SprintManager />);
		fireEvent.click(await button(trigger));
		type(/Name/, "Other");
		submit();
		const dialog = screen.getByRole("dialog");
		expect((await within(dialog).findByRole("alert")).textContent).toContain("500");
		expect((screen.getByLabelText(/Name/) as HTMLInputElement).value).toBe("Other");
	});
});

describe("SprintManager: status", () => {
	it("starts a planned sprint", async () => {
		const api = fakeSprintApi([makeSprint()]);
		render(<SprintManager />);
		fireEvent.click(await button("Start sprint"));
		await button("Complete sprint");
		expect(api.writes()[0].body).toEqual({ status: "active" });
	});

	it("reopens a completed sprint", async () => {
		const api = fakeSprintApi([makeSprint({ status: "completed" })]);
		render(<SprintManager />);
		fireEvent.click(await button("Reopen sprint"));
		await button("Complete sprint");
		expect(api.writes()[0].body).toEqual({ status: "active" });
	});

	it("completes after confirmation and shows the summary", async () => {
		const api = fakeSprintApi([makeSprint({ status: "active" })]);
		render(<SprintManager />);
		fireEvent.click(await button("Complete sprint"));
		expect(api.writes()).toEqual([]);
		fireEvent.click(await button("Yes, complete"));
		expect(await screen.findByText("Sprint complete: Sprint 1")).toBeTruthy();
		expect(await button("Reopen sprint")).toBeTruthy();
		expect(api.writes()[0].body).toEqual({ status: "completed" });
	});

	it.each([
		["start", "planned" as const, ["Start sprint"]],
		["complete", "active" as const, ["Complete sprint", "Yes, complete"]],
		["reopen", "completed" as const, ["Reopen sprint"]],
	])("reports a failed %s", async (_, status, clicks) => {
		fakeSprintApi([makeSprint({ status })], { fail: { PATCH: { status: 500 } } });
		render(<SprintManager />);
		for (const name of clicks) fireEvent.click(await button(name));
		expect((await screen.findByRole("alert")).textContent).toContain("500");
		expect(screen.queryByText(/Sprint complete:/)).toBeNull();
	});
});

describe("SprintManager: delete", () => {
	it.each([
		[0, "No issues are in this sprint. This can't be undone."],
		[1, "1 issue will leave this sprint. The issue itself is kept. This can't be undone."],
		[7, "7 issues will leave this sprint. The issues themselves are kept. This can't be undone."],
	])("says what happens to %i issues, then deletes", async (issueCount, text) => {
		const api = fakeSprintApi([makeSprint()], { issueCount });
		render(<SprintManager />);
		fireEvent.click(await button("Delete sprint Sprint 1"));
		expect(await screen.findByText(text)).toBeTruthy();
		expect(screen.getByText("Delete “Sprint 1”?")).toBeTruthy();
		expect(api.writes()).toEqual([]);

		fireEvent.click(await button("Delete sprint"));
		expect(await screen.findByText("No sprints yet.")).toBeTruthy();
		expect(screen.getByText("0 sprints")).toBeTruthy();
		expect(api.writes()).toEqual([{ method: "DELETE", url: "/api/sprints/s1", body: undefined }]);
	});

	it("reports a failed delete in the dialog", async () => {
		fakeSprintApi([makeSprint()], { fail: { DELETE: { status: 500 } } });
		render(<SprintManager />);
		fireEvent.click(await button("Delete sprint Sprint 1"));
		await screen.findByText(/No issues are in this sprint/);
		fireEvent.click(await button("Delete sprint"));
		const dialog = screen.getByRole("dialog");
		expect((await within(dialog).findByRole("alert")).textContent).toContain("500");
		expect(rows()).toHaveLength(1);
	});

	it("cannot delete before the issues are counted", async () => {
		fakeSprintApi([makeSprint()], { failCount: true });
		render(<SprintManager />);
		fireEvent.click(await button("Delete sprint Sprint 1"));
		expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't count/);
		expect(((await button("Delete sprint")) as HTMLButtonElement).disabled).toBe(true);
	});
});

describe("SprintManager: active notice", () => {
	it("is absent with no active sprint", async () => {
		fakeSprintApi([makeSprint()]);
		render(<SprintManager />);
		await screen.findByRole("link", { name: "Sprint 1" });
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("names one active sprint", async () => {
		fakeSprintApi([makeSprint({ status: "active" })]);
		render(<SprintManager />);
		await screen.findByTestId("sprint-row");
		const notice = await screen.findByRole("status");
		expect(notice.textContent).toBe("Sprint Sprint 1 is currently active.");
		expect(within(notice).getByRole("link").getAttribute("href")).toBe(
			"/projects/PROJ/sprints/1/sprint-1"
		);
	});

	it("names both of two started sprints, and completing one leaves the other", async () => {
		fakeSprintApi([makeSprint(), makeSprint({ id: "s2", number: 2, name: "Sprint 2" })]);
		render(<SprintManager />);
		await screen.findByRole("link", { name: "Sprint 2" });
		fireEvent.click(screen.getAllByRole("button", { name: "Start sprint" })[0]);
		await screen.findByRole("status");
		fireEvent.click(await button("Start sprint"));
		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toBe(
				"2 sprints are currently active:Sprint 1Sprint 2"
			)
		);
		expect(
			within(screen.getByRole("status"))
				.getAllByRole("link")
				.map((a) => a.getAttribute("href"))
		).toEqual(["/projects/PROJ/sprints/1/sprint-1", "/projects/PROJ/sprints/2/sprint-2"]);

		fireEvent.click(screen.getAllByRole("button", { name: "Complete sprint" })[0]);
		fireEvent.click(await button("Yes, complete"));
		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toBe("Sprint Sprint 2 is currently active.")
		);
	});

	it("does not warn against a second active sprint in the form", async () => {
		fakeSprintApi([makeSprint({ status: "active" })]);
		render(<SprintManager />);
		fireEvent.click(await button(/New sprint/));
		expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();
	});
});

describe("SprintManager: without write access", () => {
	it("shows no write buttons but still links and copies", async () => {
		const api = fakeSprintApi(
			[makeSprint({ status: "active" }), makeSprint({ id: "s2", number: 2, name: "Sprint 2" })],
			{ canWrite: false }
		);
		render(<SprintManager />);
		await screen.findByRole("link", { name: "Sprint 2" });
		await waitFor(() => expect(api.calls.some((c) => c.url.includes("writable=true"))).toBe(true));
		expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
			"Copy link to sprint Sprint 1",
			"Copy link to sprint Sprint 2",
		]);
	});
});
