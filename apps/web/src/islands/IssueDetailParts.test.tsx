// IssueDetailParts island — BodySection overflow-containment regression test (PROJ-344),
// updated for PROJ-603.
//
// A wide markdown table or a long unbroken code line must not force the whole
// page to scroll horizontally on mobile. PROJ-344 originally made the whole
// `.prose` box a horizontal scrollport (`overflow-x-auto`) to contain them —
// but per the CSS overflow spec, setting overflow-x to a non-visible value
// while overflow-y stays visible forces overflow-y to `auto` too, turning the
// entire box into a scrollport that clips anything an ordered/unordered list
// marker renders outside its gutter (PROJ-603). The fix moves the scroll
// boundary onto the individual elements that actually need it: <pre> already
// gets `overflow-x: auto` from Typography by default, and each rendered
// <table> is wrapped in a `.table-scroll` div that gets the same via
// MERMAID_PROSE_STYLES (PROJ-605: the wrapper carries the scroll boundary
// instead of `display: block` on <table> itself, so a narrow table still
// renders full-width instead of shrinking to content). jsdom doesn't lay out
// real pixel widths, so this asserts the containing classes/rules rather than
// measured overflow.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/client";
import { resetLocalesForTests } from "../i18n/locales";
import { resetI18nForTests } from "../i18n/runtime";
import { clearLinkPreviewCache } from "../utils/link-cards";

vi.mock("./LazyMarkdownEditor", async () => {
	const { h } = await import("preact");
	return {
		default: (props: { value: string; onChange: (v: string) => void; ariaLabel?: string }) =>
			h("textarea", {
				"data-markdown-editor": "",
				"aria-label": props.ariaLabel ?? "Markdown editor",
				value: props.value,
				onInput: (e: Event) => props.onChange((e.target as HTMLTextAreaElement).value),
			}),
	};
});

import {
	AttachmentsSection,
	BodySection,
	CommentsSection,
	RefChip,
	RelationsSection,
	SidebarPanel,
} from "./IssueDetailParts";
import type { Comment, IssueData } from "./issue-detail-helpers";

const WIDE_TABLE_BODY = `
| Column A | Column B | Column C | Column D | Column E | Column F | Column G |
| --- | --- | --- | --- | --- | --- | --- |
| aaaaaaaaaa | bbbbbbbbbb | cccccccccc | dddddddddd | eeeeeeeeee | ffffffffff | gggggggggg |

\`\`\`
${"x".repeat(200)}
\`\`\`
`;

const ISSUE: IssueData = {
	id: "i1",
	number: 1,
	title: "Issue with wide content",
	body: WIDE_TABLE_BODY,
	priority: "medium",
	assignee_id: null,
	assignee_name: null,
	parent_id: null,
	project_key: "PROJ",
	project_name: "Projektor",
	type_id: null,
	type_key: null,
	type_name: null,
	status_id: null,
	status_key: null,
	status_name: null,
	status_category: null,
	created_at: 1000,
	updated_at: 1000,
	customFields: [],
};

describe("BodySection", () => {
	it("does not turn the .prose box itself into a scrollport (PROJ-603)", async () => {
		render(
			<BodySection
				issue={ISSUE}
				issueId={ISSUE.id}
				workspaceSlug="ws"
				fetchIssue={async () => {}}
			/>
		);

		const table = await screen.findByRole("table");
		const container = table.closest(".prose");
		expect(container).toBeTruthy();
		// PROJ-603: overflow-x-auto here forces overflow-y to auto too (CSS
		// overflow spec), clipping outside-positioned list markers. The scroll
		// boundary now lives on <pre>/<table> themselves, not this container.
		expect(container?.className).not.toContain("overflow-x-auto");
		expect(container?.className).toContain("break-words");

		// The long code line rendered inside <pre>, which still self-scrolls
		// (Typography's default `pre { overflow-x: auto }`).
		const pre = container?.querySelector("pre");
		expect(pre).toBeTruthy();
		expect(pre?.closest(".prose")).toBe(container);
	});

	it("wraps wide tables in .table-scroll for their own scroll boundary (PROJ-603, PROJ-605)", async () => {
		render(
			<BodySection
				issue={ISSUE}
				issueId={ISSUE.id}
				workspaceSlug="ws"
				fetchIssue={async () => {}}
			/>
		);

		const table = await screen.findByRole("table");
		// renderMd's table renderer (markdown.ts) wraps every rendered <table> in
		// this div — the scroll boundary lives on the wrapper, not the table.
		expect(table.parentElement?.className).toBe("table-scroll");

		const styleTags = Array.from(document.querySelectorAll("style"));
		const tableRule = styleTags
			.map((s) => s.textContent)
			.find((css) => css?.includes(".prose .table-scroll"));
		expect(tableRule).toBeTruthy();
		expect(tableRule).toContain("overflow-x: auto");
	});
});

// Mermaid hydration (PROJ-447) — mirrors markdown.test.ts's mocked-mermaid approach,
// but through the island so we assert the effect actually wires up renderMermaidDiagrams.
describe("BodySection — mermaid hydration", () => {
	afterEach(() => {
		vi.doUnmock("mermaid");
		vi.resetModules();
	});

	it("hydrates a mermaid fence in the issue body", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		const initialize = vi.fn();
		vi.doMock("mermaid", () => ({ default: { initialize, run } }));
		vi.resetModules();
		const { BodySection: MockedBodySection } = await import("./IssueDetailParts");

		render(
			<MockedBodySection
				issue={{ ...ISSUE, body: "```mermaid\ngraph TD\n    A --> B\n```" }}
				issueId={ISSUE.id}
				workspaceSlug="ws"
				fetchIssue={async () => {}}
			/>
		);

		await waitFor(() => {
			expect(run).toHaveBeenCalled();
		});
	});

	it("does not hydrate (mermaid.run is never called) for a body without a fence", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		const initialize = vi.fn();
		vi.doMock("mermaid", () => ({ default: { initialize, run } }));
		vi.resetModules();
		const { BodySection: MockedBodySection } = await import("./IssueDetailParts");

		render(
			<MockedBodySection
				issue={ISSUE}
				issueId={ISSUE.id}
				workspaceSlug="ws"
				fetchIssue={async () => {}}
			/>
		);

		await screen.findByRole("table");
		expect(run).not.toHaveBeenCalled();
	});
});

const COMMENT: Comment = {
	id: "c1",
	body: "```mermaid\ngraph TD\n    A --> B\n```",
	author_id: "u1",
	author_name: "Author",
	author_email: "author@example.com",
	created_at: 1000,
};

describe("CommentsSection — mermaid hydration", () => {
	afterEach(() => {
		vi.doUnmock("mermaid");
		vi.resetModules();
	});

	it("hydrates a mermaid fence in a comment body", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		const initialize = vi.fn();
		vi.doMock("mermaid", () => ({ default: { initialize, run } }));
		vi.resetModules();
		const { CommentsSection: MockedCommentsSection } = await import("./IssueDetailParts");

		render(
			<MockedCommentsSection
				issueId="i1"
				workspaceSlug="ws"
				comments={[COMMENT]}
				currentUserId={null}
				fetchComments={async () => {}}
			/>
		);

		await waitFor(() => {
			expect(run).toHaveBeenCalled();
		});
	});
});

// PROJ-1037: comments get the markdown editor (so a pasted link becomes a card) and a
// bare link in a posted comment renders as a card.
describe("CommentsSection — link cards (PROJ-1037)", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		clearLinkPreviewCache();
	});

	it("uses the markdown editor for a new comment", async () => {
		render(
			<CommentsSection
				issueId="i1"
				workspaceSlug="ws"
				comments={[]}
				currentUserId={null}
				fetchComments={async () => {}}
			/>
		);
		// Progressive disclosure: a one-line prompt first; the editor appears on click.
		expect(screen.queryByLabelText("Add a comment")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Add a comment…" }));
		const editor = await screen.findByLabelText("Add a comment");
		expect(editor.hasAttribute("data-markdown-editor")).toBe(true);
	});

	it("collapses back to the prompt on Cancel when nothing was typed", async () => {
		render(
			<CommentsSection
				issueId="i1"
				workspaceSlug="ws"
				comments={[]}
				currentUserId={null}
				fetchComments={async () => {}}
			/>
		);
		fireEvent.click(screen.getByRole("button", { name: "Add a comment…" }));
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
		expect(screen.getByRole("button", { name: "Add a comment…" })).toBeTruthy();
	});

	it("renders a bare issue link in a comment as a card", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						url: "/projects/PROJ/issues/7",
						kind: "issue",
						title: "Linked issue",
						description: null,
						image: null,
						siteName: null,
						ref: "PROJ-7",
						status: "Todo",
						type: "Bug",
						priority: "high",
						assignee: "Ada",
						updatedAt: 1000,
						section: null,
					}),
					{ status: 200, headers: { "content-type": "application/json" } }
				)
			)
		);
		const { container } = render(
			<CommentsSection
				issueId="i1"
				workspaceSlug="ws"
				comments={[
					{ ...COMMENT, body: `${window.location.origin}/projects/PROJ/issues/7/linked-issue` },
				]}
				currentUserId={null}
				fetchComments={async () => {}}
			/>
		);
		await waitFor(() =>
			expect(container.querySelector(".link-card__ref")?.textContent).toBe("PROJ-7")
		);
		const details = [...container.querySelectorAll(".link-card__detail")].map((n) => n.textContent);
		expect(details).toEqual(["Bug", "high priority", "Ada"]);
	});
});

// PROJ-876: DELETE /api/files/:id answers 204; apiFetch used to throw on the empty body,
// the catch swallowed it, and the deleted attachment stayed listed until a reload.
describe("AttachmentsSection delete (PROJ-876)", () => {
	afterEach(() => vi.unstubAllGlobals());

	const attachment = {
		id: "att-1",
		kind: "file" as const,
		filename: "notes.txt",
		contentType: "text/plain",
		size: 10,
		url: null,
		createdAt: 0,
		wikiPage: null,
	};

	it("refreshes the list after a 204 delete", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
		const fetchAttachments = vi.fn().mockResolvedValue(undefined);
		render(
			<AttachmentsSection
				issueId="i1"
				workspaceSlug="ws"
				attachments={[attachment]}
				fetchAttachments={fetchAttachments}
			/>
		);
		screen.getByLabelText(/Remove notes\.txt/).click();
		await waitFor(() => expect(fetchAttachments).toHaveBeenCalled());
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("shows an error when the delete fails", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 403 }));
		const fetchAttachments = vi.fn().mockResolvedValue(undefined);
		render(
			<AttachmentsSection
				issueId="i1"
				workspaceSlug="ws"
				attachments={[attachment]}
				fetchAttachments={fetchAttachments}
			/>
		);
		screen.getByLabelText(/Remove notes\.txt/).click();
		await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Couldn't delete/));
		expect(fetchAttachments).not.toHaveBeenCalled();
	});
});

// PROJ-961: a done issue that spawned a follow-up reads "Partially done → PROJ-n".
describe("RelationsSection follow-ups (PROJ-961)", () => {
	const followedBy = {
		id: "l1",
		type: "followed_by" as const,
		linkedIssueId: "i2",
		linkedIssueTitle: "Follow-up: Issue",
		linkedIssueNumber: 7,
		linkedIssueProjectKey: "PROJ",
		linkedIssueStatusCategory: "todo",
		createdById: "u1",
		createdAt: 0,
	};

	function renderWith(category: string | null, links = [followedBy]) {
		render(
			<RelationsSection
				issueId="i1"
				workspaceSlug="ws"
				links={links}
				fetchingLinks={false}
				fetchLinks={vi.fn().mockResolvedValue(undefined)}
				issueStatusCategory={category}
			/>
		);
	}

	it("labels the follow-up 'Partially done →' on a done issue", () => {
		renderWith("done");
		expect(screen.getByText("Partially done →")).toBeTruthy();
		expect(screen.getByText("PROJ-7")).toBeTruthy();
	});

	it("labels it 'Followed by' while the issue is still open", () => {
		renderWith("in_progress");
		expect(screen.getByText("Followed by")).toBeTruthy();
		expect(screen.queryByText("Partially done →")).toBeNull();
	});

	it("shows 'Follows from' on the follow-up itself", () => {
		renderWith("todo", [{ ...followedBy, type: "follows_from" as never }]);
		expect(screen.getByText("Follows from")).toBeTruthy();
	});
});

describe("AttachmentsSection — add actions layout", () => {
	it("keeps the three add actions in one wrapping row on phones (no stacked column)", () => {
		render(
			<AttachmentsSection
				issueId="i1"
				workspaceSlug="ws"
				attachments={[]}
				fetchAttachments={async () => {}}
			/>
		);
		const row = screen.getByTestId("attachment-actions");
		expect(row.className).toContain("flex-wrap");
		expect(row.className).not.toContain("max-sm:flex-col");
		expect(row.querySelectorAll("button")).toHaveLength(3);
	});
});

// Screen readers announce a button by its accessible name; an icon's <title> used to
// win, so every pencil button was just "Edit". Each now names what it edits.
describe("Issue detail — distinct button names", () => {
	it("names the copy-link chip after the issue", () => {
		render(<RefChip issueRef="WEB-1" copyUrl="https://example.test/i/1" />);
		expect(screen.getByRole("button", { name: "Copy link to WEB-1" })).toBeTruthy();
	});

	it("pencil icons are decorative (no <title> to override the button's name)", () => {
		const source = readFileSync(join(__dirname, "IssueDetailParts.tsx"), "utf-8");
		expect(source).not.toMatch(/<title>Edit<\/title>/);
		for (const key of ["issueDetail.editTitle", "issueDetail.editDescription"]) {
			expect(source).toContain(`t("${key}")`);
		}
	});
});

// Multiple assignees (Dec 2026): the sidebar Assignees field is a multi-select
// showing first +N, and toggling one member calls changeAssignees with the
// remaining set — never clearing the others.
describe("SidebarPanel — multiple assignees", () => {
	const MEMBERS = [
		{ id: "u1", name: "Ana", email: "ana@example.com" },
		{ id: "u2", name: "Ben", email: "ben@example.com" },
		{ id: "u3", name: "Cid", email: "cid@example.com" },
	];
	const TWO_ASSIGNEE_ISSUE: IssueData = {
		...ISSUE,
		assignee_id: "u1",
		assignee_name: "Ana",
		assignees: [
			{ id: "u1", name: "Ana" },
			{ id: "u2", name: "Ben" },
		],
	};

	function renderPanel(
		changeAssignees: (ids: string[]) => void,
		issue: IssueData = TWO_ASSIGNEE_ISSUE
	) {
		return render(
			<SidebarPanel
				issue={issue}
				issueId={issue.id}
				workspaceSlug="ws"
				statuses={[]}
				taskTypes={[]}
				members={MEMBERS}
				sprints={[]}
				updatingStatus={false}
				updatingPriority={false}
				updatingAssignee={false}
				updatingSprint={false}
				updatingType={false}
				typeChangeError={null}
				changeStatus={() => {}}
				changePriority={() => {}}
				changeAssignees={changeAssignees}
				changeSprint={() => {}}
				changeType={() => {}}
				projectTags={null}
				tagsError={null}
				changeTags={() => {}}
				fetchIssue={async () => {}}
			/>
		);
	}

	it("shows the first assignee +N and lists all names in the tooltip", () => {
		renderPanel(() => {});
		const trigger = screen.getByRole("combobox", { name: "Change assignees" });
		expect(trigger.textContent).toContain("Ana +1");
		expect(trigger.getAttribute("title")).toBe("Ana, Ben");
	});

	it("deselecting one assignee keeps the other", () => {
		const changeAssignees = vi.fn();
		renderPanel(changeAssignees);
		fireEvent.click(screen.getByRole("combobox", { name: "Change assignees" }));
		fireEvent.click(screen.getByRole("option", { name: "Ben" }));
		expect(changeAssignees).toHaveBeenCalledWith(["u1"]);
	});

	it("shows an assignee who is no longer a member and lets them be removed", () => {
		const changeAssignees = vi.fn();
		const issue: IssueData = {
			...ISSUE,
			assignee_id: "gone",
			assignee_name: "Gone User",
			assignees: [
				{ id: "gone", name: "Gone User" },
				{ id: "u1", name: "Ana" },
			],
		};
		renderPanel(changeAssignees, issue);
		const trigger = screen.getByRole("combobox", { name: "Change assignees" });
		expect(trigger.textContent).toContain("Gone User +1");
		fireEvent.click(trigger);
		fireEvent.click(screen.getByRole("option", { name: "Gone User" }));
		expect(changeAssignees).toHaveBeenCalledWith(["u1"]);
	});

	it("selecting a third member appends it to the set", () => {
		const changeAssignees = vi.fn();
		renderPanel(changeAssignees);
		fireEvent.click(screen.getByRole("combobox", { name: "Change assignees" }));
		fireEvent.click(screen.getByRole("option", { name: "Cid" }));
		expect(changeAssignees).toHaveBeenCalledWith(["u1", "u2", "u3"]);
	});

	it("shows the full set as plain text when there are no members to pick from", () => {
		const { container } = render(
			<SidebarPanel
				issue={TWO_ASSIGNEE_ISSUE}
				issueId={TWO_ASSIGNEE_ISSUE.id}
				workspaceSlug="ws"
				statuses={[]}
				taskTypes={[]}
				members={[]}
				sprints={[]}
				updatingStatus={false}
				updatingPriority={false}
				updatingAssignee={false}
				updatingSprint={false}
				updatingType={false}
				typeChangeError={null}
				changeStatus={() => {}}
				changePriority={() => {}}
				changeAssignees={() => {}}
				changeSprint={() => {}}
				changeType={() => {}}
				projectTags={null}
				tagsError={null}
				changeTags={() => {}}
				fetchIssue={async () => {}}
			/>
		);
		expect(container.textContent).toContain("Ana +1");
		expect(screen.queryByRole("combobox", { name: "Change assignees" })).toBeNull();
	});
});

describe("SidebarPanel — story points", () => {
	function renderPanel() {
		return render(
			<SidebarPanel
				issue={ISSUE}
				issueId={ISSUE.id}
				workspaceSlug="ws"
				statuses={[]}
				taskTypes={[]}
				members={[]}
				sprints={[]}
				updatingStatus={false}
				updatingPriority={false}
				updatingAssignee={false}
				updatingSprint={false}
				updatingType={false}
				typeChangeError={null}
				changeStatus={() => {}}
				changePriority={() => {}}
				changeAssignees={() => {}}
				changeSprint={() => {}}
				changeType={() => {}}
				projectTags={null}
				tagsError={null}
				changeTags={() => {}}
				fetchIssue={async () => {}}
			/>
		);
	}

	function stubPatch(ok: boolean) {
		const fetchMock = vi
			.fn()
			.mockImplementation(() =>
				Promise.resolve(
					ok
						? { ok: true, status: 200, json: () => Promise.resolve({}) }
						: { ok: false, status: 500, json: () => Promise.resolve({ error: "boom" }) }
				)
			);
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	function patchCalls(fetchMock: ReturnType<typeof vi.fn>) {
		return fetchMock.mock.calls.filter(
			(c) => (c[1] as RequestInit | undefined)?.method === "PATCH"
		);
	}

	it("keeps the editor open and shows an alert when saving fails", async () => {
		const fetchMock = stubPatch(false);
		renderPanel();
		fireEvent.click(screen.getByRole("button", { name: "Set story points" }));
		const input = screen.getByRole("textbox", { name: "Story points" });
		fireEvent.input(input, { target: { value: "5" } });
		fireEvent.keyDown(input, { key: "Enter" });
		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toMatch(/Couldn't save/);
		expect(screen.getByRole("textbox", { name: "Story points" })).toBeTruthy();
		expect(patchCalls(fetchMock)).toHaveLength(1);
	});

	it("sends one PATCH when Enter is followed by blur", async () => {
		const fetchMock = stubPatch(true);
		renderPanel();
		fireEvent.click(screen.getByRole("button", { name: "Set story points" }));
		const input = screen.getByRole("textbox", { name: "Story points" });
		fireEvent.input(input, { target: { value: "5" } });
		fireEvent.keyDown(input, { key: "Enter" });
		fireEvent.blur(input);
		await waitFor(() => expect(screen.queryByRole("textbox", { name: "Story points" })).toBeNull());
		expect(patchCalls(fetchMock)).toHaveLength(1);
	});
});

describe("CommentsSection — action attribution", () => {
	it("shows the person behind named agent sessions, unnamed agents, and keeps human and legacy comments plain", () => {
		const comments: Comment[] = [
			{
				id: "c-human",
				body: "Human reply",
				author_id: "u1",
				author_name: "Alex Rivera",
				author_email: "alex@example.com",
				author_kind: "human",
				created_at: 1000,
			},
			{
				id: "c-session-a",
				body: "Review note",
				author_id: "u1",
				author_name: "Alex Rivera",
				author_email: "alex@example.com",
				author_kind: "agent",
				agent_name: "Release reviewer",
				created_at: 1001,
			},
			{
				id: "c-session-b",
				body: "Second agent check",
				author_id: "u1",
				author_name: "Alex Rivera",
				author_email: "alex@example.com",
				author_kind: "agent",
				agent_name: "Triage assistant",
				created_at: 1002,
			},
			{
				id: "c-unnamed-agent",
				body: "Anonymous agent reply",
				author_id: "u1",
				author_name: "Alex Rivera",
				author_email: "alex@example.com",
				author_kind: "agent",
				created_at: 1003,
			},
			{
				id: "c-legacy",
				body: "Legacy reply",
				author_id: "u1",
				author_name: "Alex Rivera",
				author_email: "alex@example.com",
				author_kind: null,
				created_at: 1004,
			},
		];

		render(
			<CommentsSection
				issueId="i1"
				workspaceSlug="ws"
				comments={comments}
				currentUserId={null}
				fetchComments={async () => {}}
			/>
		);

		expect(screen.getByText("Release reviewer")).toBeTruthy();
		expect(screen.getByText("Triage assistant")).toBeTruthy();
		expect(screen.getByText("Agent")).toBeTruthy();
		// Three delegated comments show "on behalf of Alex Rivera"; human & legacy do not.
		expect(screen.getAllByText(/on behalf of Alex Rivera/)).toHaveLength(3);
		expect(screen.getAllByText("Alex Rivera")).toHaveLength(2);
	});
});

describe("CommentsSection — attribution localization", () => {
	afterEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		document.documentElement.removeAttribute("lang");
	});

	it("renders an unnamed agent and the person behind it in the active language", async () => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		const comments: Comment[] = [
			{
				id: "c-unnamed-agent",
				body: "Anonymous agent reply",
				author_id: "u1",
				author_name: "Alex Rivera",
				author_email: "alex@example.com",
				author_kind: "agent",
				created_at: 1000,
			},
		];

		render(
			<CommentsSection
				issueId="i1"
				workspaceSlug="ws"
				comments={comments}
				currentUserId={null}
				fetchComments={async () => {}}
			/>
		);
		expect(screen.getByText("Agent")).toBeTruthy();
		expect(screen.getByText("· on behalf of Alex Rivera")).toBeTruthy();

		await setLocale("tr");
		expect(await screen.findByText("Ajan")).toBeTruthy();
		expect(await screen.findByText("· Alex Rivera adına")).toBeTruthy();
		expect(screen.queryByText("Agent")).toBeNull();
		expect(screen.queryByText("· on behalf of Alex Rivera")).toBeNull();
	});
});
