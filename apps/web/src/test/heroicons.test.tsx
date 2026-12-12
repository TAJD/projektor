// Scratch probe: does a Heroicons React component render as a Preact VNode
// under vitest (react aliased to preact/compat)? Deleted after the probe.
import { CheckIcon } from "@heroicons/react/24/outline";
import { render, screen } from "@testing-library/preact";
import { describe, expect, it } from "vitest";

describe("heroicons compat probe", () => {
	it("renders a CheckIcon svg", () => {
		render(
			<span>
				<CheckIcon className="h-4 w-4" aria-hidden="true" />
			</span>
		);
		const svg = document.querySelector("svg");
		expect(svg).not.toBeNull();
		expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
		expect(screen.getByText("", { selector: "span" })).toBeTruthy();
	});
});
