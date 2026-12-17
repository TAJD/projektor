import { act, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetApiFetchStateForTests } from "../utils/api-client";
import { foldTagName, trimTagName, useProjectTags } from "./project-tags";

describe("tag name rules match the API", () => {
	it("folds A-Z only, like the server", () => {
		expect(foldTagName("BUG")).toBe("bug");
		expect(foldTagName("Ärger")).toBe("Ärger");
		expect(foldTagName("Ärger")).not.toBe(foldTagName("ärger"));
	});

	it("trims space, tab, CR and LF only", () => {
		expect(trimTagName(" \t\r\nbug \n")).toBe("bug");
		expect(trimTagName("\u00a0nb")).toBe("\u00a0nb");
	});
});

function Harness({ projectId }: Readonly<{ projectId: string | null }>) {
	const { tags, error, reload } = useProjectTags(projectId);
	return (
		<div>
			<span data-testid="tags">
				{tags === null ? "loading" : tags.map((t) => t.name).join(",")}
			</span>
			<span data-testid="error">{error ?? ""}</span>
			<button type="button" onClick={reload}>
				reload
			</button>
		</div>
	);
}

describe("useProjectTags", () => {
	let calls: string[];
	let items: Array<{ id: string; name: string; color: string; usageCount: number }>;

	beforeEach(() => {
		__resetApiFetchStateForTests();
		calls = [];
		items = [{ id: "t1", name: "bug", color: "#e5484d", usageCount: 3 }];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: unknown) => {
				calls.push(String(url));
				const body = { items: [...items] };
				return Promise.resolve({ ok: true, status: 200, json: async () => body });
			})
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("loads the project's tags", async () => {
		render(<Harness projectId="p1" />);
		expect(await screen.findByText("bug")).toBeTruthy();
		expect(calls).toEqual(["/api/projects/p1/tags"]);
	});

	it("fetches nothing without a project", () => {
		render(<Harness projectId={null} />);
		expect(screen.getByTestId("tags").textContent).toBe("loading");
		expect(calls).toEqual([]);
	});

	it("refetches on reload", async () => {
		render(<Harness projectId="p1" />);
		await screen.findByText("bug");
		items.push({ id: "t2", name: "ui", color: "#0090ff", usageCount: 0 });
		await act(async () => {
			screen.getByRole("button", { name: "reload" }).click();
		});
		expect(await screen.findByText("bug,ui")).toBeTruthy();
	});

	it("keeps showing the current tags while a reload is in flight", async () => {
		render(<Harness projectId="p1" />);
		await screen.findByText("bug");
		let release: () => void = () => {};
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation(
				() =>
					new Promise((resolve) => {
						release = () =>
							resolve({
								ok: true,
								status: 200,
								json: async () => ({
									items: [...items, { id: "t2", name: "ui", color: "#0090ff", usageCount: 0 }],
								}),
							});
					})
			)
		);
		await act(async () => {
			screen.getByRole("button", { name: "reload" }).click();
		});
		expect(screen.getByTestId("tags").textContent).toBe("bug");
		await act(async () => release());
		expect(await screen.findByText("bug,ui")).toBeTruthy();
	});

	it("clears the list when the project changes", async () => {
		const { rerender } = render(<Harness projectId="p1" />);
		await screen.findByText("bug");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation(() => new Promise(() => {}))
		);
		rerender(<Harness projectId="p2" />);
		expect(screen.getByTestId("tags").textContent).toBe("loading");
	});

	it("reports a failed load", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: "boom" }) })
		);
		render(<Harness projectId="p1" />);
		await vi.waitFor(() => expect(screen.getByTestId("error").textContent).not.toBe(""));
		expect(screen.getByTestId("tags").textContent).toBe("loading");
	});
});
