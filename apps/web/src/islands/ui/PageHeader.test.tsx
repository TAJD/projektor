import { render, screen } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import { PageHeader } from "./PageHeader";

describe("PageHeader", () => {
	it("renders one h1 and the breadcrumb, linking all but the current page", () => {
		const { container } = render(
			<PageHeader
				title="Sprints"
				breadcrumb={[{ label: "Projects", href: "/" }, { label: "Demo" }]}
			/>
		);
		expect(container.querySelectorAll("h1")).toHaveLength(1);
		const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
		expect(nav.textContent).toBe("Projects / Demo");
		expect(nav.querySelectorAll("a")).toHaveLength(1);
	});
});
