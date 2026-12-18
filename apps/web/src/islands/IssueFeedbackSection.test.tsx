import { render, screen } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import { IssueFeedbackSection } from "./IssueFeedbackSection";

const item = (n: number, over: Record<string, unknown> = {}) => ({
	id: `f${n}`,
	rating: 4,
	ratingScale: "five_star",
	body: `Comment ${n}`,
	submitterLabel: "alice@example.com",
	appVersion: "1.2.0",
	sourceName: "Widget",
	status: "actioned",
	createdAt: 1000 + n,
	...over,
});

describe("IssueFeedbackSection", () => {
	it("renders nothing without feedback", () => {
		const { container } = render(<IssueFeedbackSection feedback={undefined} projectId="p1" />);
		expect(container.innerHTML).toBe("");
	});

	it("renders the heading, items and a link to the inbox", () => {
		render(
			<IssueFeedbackSection feedback={{ total: 2, items: [item(1), item(2)] }} projectId="p 1" />
		);
		expect(screen.getByText("Feedback (2)")).toBeTruthy();
		expect(screen.getByText("Comment 1")).toBeTruthy();
		expect(screen.getAllByText(/alice@example\.com · v1\.2\.0 · Widget/)).toHaveLength(2);
		expect(screen.getAllByText("Actioned")).toHaveLength(2);
		expect(screen.getByRole("link").getAttribute("href")).toBe("/feedback?projectId=p%201");
		expect(screen.queryByText(/Showing the newest/)).toBeNull();
	});

	it("says when only the newest items are shown", () => {
		const items = Array.from({ length: 20 }, (_, i) => item(i));
		render(<IssueFeedbackSection feedback={{ total: 25, items }} projectId="p1" />);
		expect(screen.getByText("Showing the newest 20 of 25")).toBeTruthy();
	});

	it("shows HTML in a comment as literal text", () => {
		const html = '<img src=x onerror="alert(1)"> **bold**';
		const { container } = render(
			<IssueFeedbackSection feedback={{ total: 1, items: [item(1, { body: html })] }} />
		);
		expect(screen.getByText(html)).toBeTruthy();
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector("strong")).toBeNull();
		expect(screen.queryByRole("link")).toBeNull();
	});
});
