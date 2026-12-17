import { render, screen } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import { TagChips } from "./TagChips";

const TAGS = [
	{ name: "bug", color: "#e5484d" },
	{ name: "frontend", color: "#0090ff" },
	{ name: "payments", color: null },
	{ name: "urgent", color: "#f76b15" },
];

describe("TagChips", () => {
	it("renders nothing without tags", () => {
		const { container } = render(<TagChips tags={[]} />);
		expect(container.innerHTML).toBe("");
	});

	it("tints a chip with its tag colour and leaves an uncoloured tag plain", () => {
		render(<TagChips tags={TAGS} />);
		expect(screen.getByText("bug").style.borderColor).toBe("rgb(229, 72, 77)");
		expect(screen.getByText("payments").getAttribute("style")).toBeNull();
	});

	it("shows at most max chips and counts the rest, naming them in the title", () => {
		render(<TagChips tags={TAGS} max={2} />);
		expect(screen.getByText("bug")).toBeTruthy();
		expect(screen.getByText("frontend")).toBeTruthy();
		expect(screen.queryByText("payments")).toBeNull();
		const more = screen.getByText("+2");
		expect(more.getAttribute("title")).toBe("payments, urgent");
	});

	it("shows every tag when they fit within max", () => {
		render(<TagChips tags={TAGS.slice(0, 2)} max={3} />);
		expect(screen.queryByText(/^\+/)).toBeNull();
	});
});
