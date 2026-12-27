import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatDate } from "../../lib/date";
import { fakeSprintApi, makeSprint } from "../../test/sprint-api";
import { stubSwitcher } from "../../test/sprint-switcher";
import { stubLocation } from "../../test/stub-location";
import type { BacklogSprint } from "../board-utils";
import SprintBannerSection, { type SprintDetail } from "./SprintBannerSection";

const ORIGINAL_TZ = process.env.TZ;
afterEach(() => {
	process.env.TZ = ORIGINAL_TZ;
});

const setSprints = vi.fn();

function Board({ initial }: { initial: SprintDetail }) {
	const [detail, setDetail] = useState<SprintDetail | null>(initial);
	return (
		<SprintBannerSection
			switcher={stubSwitcher(detail ?? undefined)}
			projectKey="PROJ"
			setSprintDetail={setDetail}
			setSprints={setSprints}
			reloadSprint={vi.fn()}
			issues={[]}
		/>
	);
}

function renderBoard(over: Partial<SprintDetail> = {}, opts = {}) {
	const sprint = makeSprint(over);
	const api = fakeSprintApi([sprint], opts);
	render(<Board initial={sprint} />);
	return api;
}

const button = (name: string) => screen.findByRole("button", { name });

describe("SprintBannerSection actions", () => {
	it("shows the saved day west of UTC without a reload", async () => {
		process.env.TZ = "America/Los_Angeles";
		renderBoard();
		fireEvent.click(await button("Edit sprint Sprint 1"));
		fireEvent.input(screen.getByLabelText(/Start date/), { target: { value: "2026-12-30" } });
		fireEvent.input(screen.getByLabelText(/End date/), { target: { value: "2026-12-31" } });
		fireEvent.click(await button("Save"));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

		const day = (d: number) => formatDate(new Date(2026, 11, d).getTime() / 1000);
		expect(screen.getByText(`${day(30)} – ${day(31)}`)).toBeTruthy();
	});

	it("starts, then completes with confirmation and summary", async () => {
		setSprints.mockClear();
		renderBoard();
		fireEvent.click(await button("Start sprint"));
		fireEvent.click(await button("Complete sprint"));
		fireEvent.click(await button("Yes, complete"));
		expect(await screen.findByText("Sprint complete: Sprint 1")).toBeTruthy();
		expect(await button("Reopen sprint")).toBeTruthy();
		const update = setSprints.mock.calls.at(-1)?.[0] as (s: BacklogSprint[]) => BacklogSprint[];
		expect(update([{ id: "s1", number: 1, name: "Sprint 1", status: "active" }])[0].status).toBe(
			"completed"
		);
	});

	it("goes to the sprints page after deleting", async () => {
		const loc = stubLocation("/projects/PROJ/sprints/1/sprint-1");
		const assign = vi.fn();
		window.location.assign = assign;
		try {
			renderBoard({}, { issueCount: 3 });
			fireEvent.click(await button("Delete sprint Sprint 1"));
			await screen.findByText(/3 issues will leave/);
			fireEvent.click(await button("Delete sprint"));
			await waitFor(() => expect(assign).toHaveBeenCalledWith("/sprints?projectId=p1"));
		} finally {
			loc.restore();
		}
	});

	it("stays on the board when deleting fails", async () => {
		renderBoard({}, { fail: { DELETE: { status: 500 } } });
		fireEvent.click(await button("Delete sprint Sprint 1"));
		await screen.findByText(/No issues are in this sprint/);
		fireEvent.click(await button("Delete sprint"));
		const dialog = screen.getByRole("dialog");
		expect((await within(dialog).findByRole("alert")).textContent).toContain("500");
	});

	it("shows no write buttons without write access", async () => {
		const api = renderBoard({ status: "active" }, { canWrite: false });
		await waitFor(() => expect(api.calls.some((c) => c.url.includes("writable=true"))).toBe(true));
		expect(screen.getAllByRole("button").map((b) => b.textContent?.trim())).toEqual([
			"Copy link",
			"Clear sprint",
		]);
	});
});
