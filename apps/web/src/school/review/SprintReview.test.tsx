import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FLOW, SNAP } from "./fixture";
import SprintReview, { SprintReviewView } from "./SprintReview";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("SprintReviewView", () => {
	it("shows the sprint's PBIs by state with SP, and asks the person for nothing", () => {
		const { container } = render(<SprintReviewView flow={FLOW} snap={SNAP} people={new Map()} />);
		expect(container.querySelector('[data-count="done"]')?.textContent).toBe("2");
		expect(container.querySelector("[data-totals]")?.textContent).toContain("8 / 15");
		expect(container.querySelector('[data-group="done"] [data-pbi="P-13"]')).toBeNull();
		expect(
			container.querySelector('[data-group="doing"] [data-pbi="P-13"]')?.textContent
		).toContain("タスク 1/2");
		expect(container.querySelector('[data-group="dropped"] [data-pbi="P-15"]')).not.toBeNull();
		expect(container.querySelector('path[data-series="scope"]')).not.toBeNull();
		expect(container.querySelectorAll("input, textarea, select")).toHaveLength(0);
	});

	it("narrows to a genre and a person with one press each, and back", () => {
		const people = new Map([["test-haru", { name: "ハルト", avatar: null }]]);
		const { container } = render(<SprintReviewView flow={FLOW} snap={SNAP} people={people} />);
		fireEvent.click(screen.getByRole("button", { name: "発信" }));
		expect(container.querySelectorAll("[data-pbi]")).toHaveLength(1);
		fireEvent.click(screen.getByRole("button", { name: "発信" }));
		fireEvent.click(screen.getByRole("button", { name: /ハルト/ }));
		expect(
			[...container.querySelectorAll("[data-pbi]")].map((e) => e.getAttribute("data-pbi"))
		).toEqual(["P-11", "P-15"]);
		expect(container.querySelector("[data-totals]")?.textContent).not.toContain("ベロシティの平均");
	});
});

describe("SprintReview", () => {
	it("reads the sprint in the URL", async () => {
		window.history.replaceState(null, "", "/review?sprint=5");
		const urls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				urls.push(String(url));
				const body = String(url).includes("/flow")
					? FLOW
					: String(url).includes("/api/school/daily")
						? { members: [] }
						: SNAP;
				return new Response(JSON.stringify(body), {
					headers: { "Content-Type": "application/json" },
				});
			})
		);
		render(<SprintReview workspaceSlug="ws" />);
		await waitFor(() => expect(screen.getByText("Sprint 5")).toBeTruthy());
		expect(urls.some((u) => u.includes("/api/school/scrum/flow?sprint=5"))).toBe(true);
		expect(urls.some((u) => u.includes("/api/school/scrum?sprint=5&body=1"))).toBe(true);
		await waitFor(() =>
			expect(urls.some((u) => u.includes("/api/school/review/notes?sprint=5"))).toBe(true)
		);
	});
});

describe("SprintReviewView with the notes", () => {
	it("shows demo goals and reasons, and saves a reflection once when the person leaves the box", () => {
		const save = vi.fn();
		const notes = {
			canWrite: true,
			notes: { "reason:T-22": { text: "作り物の理由", revision: "r1" } },
		};
		const { container } = render(
			<SprintReviewView flow={FLOW} snap={SNAP} people={new Map()} notes={notes} save={save} />
		);
		expect(container.querySelector('[data-goal="P-11"]')?.textContent).toContain(
			"✓ ジャンルで絞れる"
		);
		expect(container.querySelector('[data-goal="P-15"]')).toBeNull();
		expect(screen.getByText(/作り物の理由/)).toBeTruthy();
		const box = screen.getByRole("textbox", { name: "良かったこと" }) as HTMLTextAreaElement;
		fireEvent.blur(box);
		expect(save).not.toHaveBeenCalled();
		box.value = "作り物の反省";
		fireEvent.blur(box);
		expect(save).toHaveBeenCalledWith("good", "作り物の反省");
		expect(screen.getByRole("button", { name: "スライド用にコピー" })).toBeTruthy();
	});

	it("shows the reflection as text to someone who can't write", () => {
		const notes = { canWrite: false, notes: { change: { text: "作り物の次", revision: "r2" } } };
		const { container } = render(
			<SprintReviewView flow={FLOW} snap={SNAP} people={new Map()} notes={notes} save={vi.fn()} />
		);
		expect(container.querySelectorAll("textarea")).toHaveLength(0);
		expect(screen.getByText("作り物の次")).toBeTruthy();
	});
});
