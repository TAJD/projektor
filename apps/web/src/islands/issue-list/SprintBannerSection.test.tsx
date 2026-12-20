import { fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import SprintBannerSection, { type SprintDetail } from "./SprintBannerSection";

const SPRINT: SprintDetail = {
	id: "s1",
	number: 1,
	name: "Sprint 1",
	status: "active",
	startDate: null,
	endDate: null,
	goal: null,
	projectId: "p1",
};

describe("SprintBannerSection", () => {
	it("copies the absolute sprint board link", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		render(
			<SprintBannerSection
				filterSprintId="s1"
				projectKey="WEB"
				sprintDetail={SPRINT}
				setSprintDetail={vi.fn()}
				setSprints={vi.fn()}
				setFilterSprintId={vi.fn()}
				issues={[]}
			/>
		);
		fireEvent.click(screen.getByRole("button", { name: "Copy link to sprint Sprint 1" }));
		expect(await screen.findByText("Copied")).toBeTruthy();
		expect(writeText).toHaveBeenCalledWith(
			`${window.location.origin}/projects/WEB/sprints/1/sprint-1`
		);
	});
});
