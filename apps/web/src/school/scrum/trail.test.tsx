// The PR trail mark: a PBI with no Task and no PR shows the one no-trace mark; one with either
// shows its PR count (or a dash). Linked-to-nothing PRs show under their author in ひと.
import { cleanup, render } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { PeopleView } from "./PeopleView";
import { Trail } from "./trail";

afterEach(cleanup);
const none = { open: 0, merged: 0, closed: 0 };

describe("Trail", () => {
	it("marks a PBI with neither Tasks nor PRs, and only that", () => {
		expect(
			render(<Trail prs={none} tasks={0} />).container.querySelector("[data-no-trace]")
		).not.toBeNull();
		cleanup();
		expect(
			render(<Trail prs={none} tasks={2} />).container.querySelector("[data-no-trace]")
		).toBeNull();
		cleanup();
		const c = render(<Trail prs={{ open: 1, merged: 2, closed: 0 }} tasks={0} />).container;
		expect(c.querySelector("[data-no-trace]")).toBeNull();
		expect(c.querySelector("[data-prs]")?.textContent).toContain("PR 3");
	});
});

describe("ひと", () => {
	it("lists PRs linked to nothing under their author, even with no PBI in the sprint", () => {
		const { container } = render(
			<PeopleView
				snap={{ sprints: [], pbis: [], tasks: [], plan: [] }}
				sprint={1}
				filter={{ genre: null, who: null }}
				names={{ gamma: "がんま" }}
				loose={[{ login: "gamma", repo: "o/r", number: 5, state: "open", title: "架空の PR" }]}
			/>
		);
		const p = container.querySelector('[data-person="gamma"]');
		expect(p?.textContent).toContain("がんま");
		expect(p?.querySelector("[data-loose]")?.textContent).toContain("架空の PR");
		expect(p?.querySelector('a[href="https://github.com/o/r/pull/5"]')).not.toBeNull();
	});
	it("lists at most 8 of them, open ones first, and counts them all", () => {
		const many = Array.from({ length: 12 }, (_, i) => ({
			login: "gamma",
			repo: "o/r",
			number: i + 1,
			state: i === 0 ? ("open" as const) : ("merged" as const),
			title: `架空 ${i + 1}`,
		}));
		const { container } = render(
			<PeopleView
				snap={{ sprints: [], pbis: [], tasks: [], plan: [] }}
				sprint={1}
				filter={{ genre: null, who: null }}
				names={{}}
				loose={many}
			/>
		);
		const box = container.querySelector("[data-loose]");
		expect(box?.textContent).toContain("（12）");
		const shown = [...(box?.querySelectorAll("li") ?? [])].map((li) => li.textContent);
		expect(shown).toHaveLength(8);
		expect(shown[0]).toContain("架空 1");
		expect(shown[1]).toContain("架空 12");
	});
});
