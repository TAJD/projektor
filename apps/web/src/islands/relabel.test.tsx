// A language change rewrites a callout's label, which replaces the rendered HTML, so
// what drawBlocks added to it has to be added again.
import { act, cleanup, render, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetI18nClientForTests, initI18n, setLocale } from "../i18n/client";
import { BodySection } from "./IssueDetailParts";
import ShareView from "./ShareView";

const BODY = "> [!NOTE]\n> Shed.\n\n```\nplain\n```";

afterEach(() => {
	cleanup();
	__resetI18nClientForTests();
	localStorage.clear();
	vi.unstubAllGlobals();
	history.pushState(null, "", "/");
});

async function expectButtonAfterLanguageChange(container: Element) {
	await waitFor(() => expect(container.querySelector(".code-copy")?.textContent).toBe("Copy"));
	await act(async () => {
		await setLocale("tr");
	});
	await waitFor(() => {
		expect(container.querySelector(".callout-title")?.textContent).toBe("Not");
		expect(container.querySelector(".code-copy")?.textContent).toBe("Kopyala");
	});
}

describe("code blocks after a language change", () => {
	it("keeps the copy button on a shared page", async () => {
		history.pushState(null, "", "/share/tok");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					kind: "wiki",
					title: "T",
					body: BODY,
					brand: {},
					expires_at: 1,
					updatedAt: 1,
				})
			)
		);
		initI18n();
		const { container } = render(<ShareView />);
		await expectButtonAfterLanguageChange(container);
	});

	it("keeps the copy button on an issue", async () => {
		initI18n();
		const issue = { id: "i1", body: BODY } as Parameters<typeof BodySection>[0]["issue"];
		const { container } = render(
			<BodySection issue={issue} issueId="i1" workspaceSlug="ws" fetchIssue={async () => {}} />
		);
		await expectButtonAfterLanguageChange(container);
	});
});
