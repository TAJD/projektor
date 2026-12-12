import { fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import FeedbackSetupSnippet, { fetchSnippet } from "./FeedbackSetupSnippet";

describe("FeedbackSetupSnippet", () => {
	it("builds a fetch call with the endpoint and token", () => {
		const s = fetchSnippet("https://pk.example/api/feedback/submit", "fbk_abc");
		expect(s).toContain('fetch("https://pk.example/api/feedback/submit"');
		expect(s).toContain('Authorization: "Bearer fbk_abc"');
		expect(s).toContain('ratingScale: "thumbs"');
	});

	it("uses a placeholder when no token is given and says where to get one", () => {
		render(<FeedbackSetupSnippet />);
		expect(screen.getByText(/Bearer YOUR_SOURCE_TOKEN/)).toBeTruthy();
		expect(screen.getByText(/rotate the token/i)).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Copy token" })).toBeNull();
	});

	it("copies the token and confirms it", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		render(<FeedbackSetupSnippet token="fbk_secret" />);
		fireEvent.click(screen.getByRole("button", { name: "Copy token" }));
		expect(await screen.findByText("Copied")).toBeTruthy();
		expect(writeText).toHaveBeenCalledWith("fbk_secret");
	});

	it("leaves the button as Copy when the clipboard is unavailable", async () => {
		const writeText = vi.fn().mockRejectedValue(new Error("denied"));
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		render(<FeedbackSetupSnippet token="fbk_secret" />);
		fireEvent.click(screen.getByRole("button", { name: "Copy example request" }));
		await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
		expect(screen.queryByText("Copied")).toBeNull();
	});
});
