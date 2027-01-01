// PROJ-1280: closing an editor must unmount it. Its div used to be reused for the rendered
// HTML, which dropped the editor without unmounting it: one still loading then drew itself
// inside the finished page.
import { act, fireEvent, render, screen } from "@testing-library/preact";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentProject } from "../lib/project-context";
import { CommentsSection } from "./IssueDetailParts";
import type { Comment } from "./issue-detail-helpers";
import WikiPage from "./WikiPage";

const { unmounted } = vi.hoisted(() => ({ unmounted: vi.fn() }));

vi.mock("./MarkdownEditor", async () => {
	const { h } = await import("preact");
	const { useEffect } = await import("preact/hooks");
	return {
		default: () => {
			useEffect(() => unmounted, []);
			return h("div", { "data-testid": "loaded-editor" });
		},
	};
});

// The wiki page's editor, which is not a component (PROJ-1330).
vi.mock("../block-editor", () => ({
	createBlockEditor: (host: HTMLElement) => {
		host.innerHTML = '<div data-testid="loaded-editor"></div>';
		return { markdown: () => "", destroy: unmounted };
	},
}));

const PAGE = {
	id: "w1",
	slug: "my-page",
	title: "My Page",
	content: "Saved text.",
	parent_id: null,
	updated_at: 1000,
	tags: [],
	owners: [],
};

const COMMENT = {
	id: "c1",
	body: "Saved text.",
	author_id: "u1",
	author_name: "User",
	author_email: "user@example.com",
	created_at: 1000,
	updated_at: 1000,
} as unknown as Comment;

function renderWikiPage() {
	render(<WikiPage slug="my-page" />);
}

function renderComment() {
	render(
		<CommentsSection
			issueId="i1"
			workspaceSlug={undefined}
			comments={[COMMENT]}
			currentUserId="u1"
			fetchComments={async () => {}}
		/>
	);
}

/** Runs the editor's dynamic import, and the render it causes, to completion. */
async function finishLoadingEditor() {
	await act(async () => {
		await Promise.all([import("./MarkdownEditor"), import("../block-editor")]);
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

beforeEach(() => {
	unmounted.mockClear();
	currentProject.value = { id: "p1", key: "PROJ", name: "Projektor", slug: null, color: null };
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => {
			const u = String(url);
			if (u.includes("/auth/me")) {
				return Response.json({ user: { id: "u1", email: "user@example.com", name: "User" } });
			}
			return Response.json(u.includes("/revisions") || u.includes("/tree") ? [] : PAGE);
		})
	);
});

describe.each([
	["wiki page", renderWikiPage, "Done"],
	["comment", renderComment, "Cancel"],
])("closing the %s editor", (_name, renderIt, close) => {
	it("before it has loaded keeps it out of the rendered text", async () => {
		renderIt();
		await screen.findByText("Saved text.");
		fireEvent.click(await screen.findByRole("button", { name: /^Edit/ }));
		fireEvent.click(screen.getByRole("button", { name: close }));
		await finishLoadingEditor();

		expect(screen.getByText("Saved text.")).toBeTruthy();
		expect(screen.queryByTestId("loaded-editor")).toBeNull();
	});

	it("after it has loaded runs its cleanup", async () => {
		renderIt();
		await screen.findByText("Saved text.");
		fireEvent.click(await screen.findByRole("button", { name: /^Edit/ }));
		await finishLoadingEditor();
		expect(screen.getByTestId("loaded-editor")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: close }));

		expect(screen.getByText("Saved text.")).toBeTruthy();
		expect(unmounted).toHaveBeenCalledTimes(1);
	});
});
