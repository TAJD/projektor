// MarkdownEditor island — rendering tests.
//
// MarkdownEditor has no network dependency. It mounts a CodeMirror editor and
// renders a live preview pane. The pattern: render with props, assert on the
// toolbar buttons and preview pane content. cleanup runs via setup.ts afterEach.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLinkPreviewCache } from "../utils/link-cards";
import MarkdownEditor, { PASTE_IMAGE_TYPES } from "./MarkdownEditor";

describe("MarkdownEditor", () => {
	it("renders the formatting toolbar with core buttons", () => {
		render(<MarkdownEditor value="" onChange={() => {}} />);
		expect(screen.getByTitle("Bold (Ctrl+B)")).toBeTruthy();
		expect(screen.getByTitle("Italic (Ctrl+I)")).toBeTruthy();
		expect(screen.getByTitle("Heading 1")).toBeTruthy();
		expect(screen.getByTitle("Heading 2")).toBeTruthy();
		expect(screen.getByTitle("Link")).toBeTruthy();
	});

	it("names the editing surface, defaulting when no ariaLabel is given (PROJ-566)", () => {
		const plain = render(<MarkdownEditor value="" onChange={() => {}} />);
		const content = plain.container.querySelector(".cm-content");
		expect(content?.getAttribute("aria-label")).toBe("Markdown editor");
		expect(content?.getAttribute("role")).toBe("textbox");
		expect(content?.getAttribute("aria-multiline")).toBe("true");

		const named = render(<MarkdownEditor value="" onChange={() => {}} ariaLabel="Description" />);
		expect(named.container.querySelector(".cm-content")?.getAttribute("aria-label")).toBe(
			"Description"
		);
	});

	it("shows 'Nothing to preview.' when value is empty", () => {
		render(<MarkdownEditor value="" onChange={() => {}} />);
		expect(screen.getByText(/Nothing to preview/i)).toBeTruthy();
	});

	it("renders markdown content in the preview pane", async () => {
		render(<MarkdownEditor value="Hello World" onChange={() => {}} />);
		// CodeMirror shows the raw text; the preview pane shows the rendered version.
		// getAllByText handles both occurrences.
		await waitFor(() => {
			const matches = screen.getAllByText("Hello World");
			expect(matches.length).toBeGreaterThan(0);
		});
	});

	it("renders mermaid diagrams in the preview pane (PROJ-883)", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		vi.doMock("mermaid", () => ({ default: { initialize: vi.fn(), run } }));
		vi.resetModules();
		try {
			const { default: Editor } = await import("./MarkdownEditor");
			render(<Editor value={"```mermaid\ngraph TD\n    A --> B\n```"} onChange={() => {}} />);
			await waitFor(() => expect(run).toHaveBeenCalledTimes(1), { timeout: 2000 });
		} finally {
			vi.doUnmock("mermaid");
			vi.resetModules();
		}
	});

	it("accepts and wires an onChange callback without throwing", () => {
		const onChange = vi.fn();
		// Verifies that the component mounts without error when onChange is provided.
		render(<MarkdownEditor value="initial content" onChange={onChange} />);
		expect(screen.getByTitle("Bold (Ctrl+B)")).toBeTruthy();
	});

	it("renders the mobile Edit / Preview toggle buttons", () => {
		render(<MarkdownEditor value="" onChange={() => {}} />);
		// The mobile toggle div is in the DOM regardless of viewport width in jsdom.
		// There are two buttons: 'Edit' and 'Preview'.
		const buttons = screen.getAllByRole("button");
		const labels = buttons.map((b) => b.textContent);
		expect(labels).toContain("Edit");
		// 'Preview' appears both as a toggle button and as a pane label.
		expect(labels.some((l) => l?.includes("Preview"))).toBe(true);
	});

	it("resets text-transform so it can't inherit an ancestor's uppercase (PROJ-210)", () => {
		// Editors are mounted under uppercase field captions (e.g. the create-issue and
		// wiki forms), and text-transform inherits — without this guard everything typed
		// renders as caps. The reset must live on the editor's own root so it holds
		// wherever the editor is mounted.
		const { container } = render(<MarkdownEditor value="" onChange={() => {}} />);
		const root = container.firstElementChild;
		expect(root?.className).toContain("normal-case");
	});

	it("resets font-weight so it can't inherit an ancestor's bold (PROJ-566)", () => {
		// Editors are mounted under font-semibold field captions, and font-weight
		// inherits — without this guard the editor body renders bold. (This is not the
		// PROJ-566 root cause, which was label-click forwarding, see below; it is still
		// a real inheritance guard for every mount site.)
		const { container } = render(<MarkdownEditor value="" onChange={() => {}} />);
		const root = container.firstElementChild;
		expect(root?.className).toContain("font-normal");
	});

	describe("debounced preview render (PROJ-227)", () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it("does not update the preview pane until the debounce elapses", async () => {
			const { rerender } = render(<MarkdownEditor value="" onChange={() => {}} />);
			expect(screen.getByText(/Nothing to preview/i)).toBeTruthy();

			rerender(<MarkdownEditor value="Fresh text" onChange={() => {}} />);

			// Preview state hasn't re-rendered yet — the empty-state message still shows.
			expect(screen.getByText(/Nothing to preview/i)).toBeTruthy();

			await vi.advanceTimersByTimeAsync(200);

			expect(screen.queryByText(/Nothing to preview/i)).toBeNull();
		});

		it("restarts the debounce timer on rapid successive edits instead of rendering each keystroke", async () => {
			const { rerender } = render(<MarkdownEditor value="" onChange={() => {}} />);

			rerender(<MarkdownEditor value="F" onChange={() => {}} />);
			await vi.advanceTimersByTimeAsync(150);
			rerender(<MarkdownEditor value="Fr" onChange={() => {}} />);
			await vi.advanceTimersByTimeAsync(150);
			rerender(<MarkdownEditor value="Fresh text" onChange={() => {}} />);

			// Each edit arrived within 200ms of the last, so no render has fired yet.
			expect(screen.getByText(/Nothing to preview/i)).toBeTruthy();

			await vi.advanceTimersByTimeAsync(200);

			expect(screen.queryByText(/Nothing to preview/i)).toBeNull();
		});
	});

	it("doesn't nest a second auto-overflow scroll container around CodeMirror's own scroller (PROJ-305)", () => {
		// CodeMirror's `.cm-scroller` already sets `overflow: auto` internally. Wrapping
		// it in a sibling container that ALSO has `overflow-auto` inside a stretched
		// flex row caused a real-browser layout thrash (content height change -> flex
		// re-stretch -> CM re-measures -> height changes again) that froze the page
		// mid-typing. jsdom has no layout engine so this can't be caught by behavior —
		// assert directly on the mount container's class instead.
		const { container } = render(<MarkdownEditor value="" onChange={() => {}} />);
		const editorPane = container.querySelector(".cm-editor")?.parentElement;
		expect(editorPane?.className).not.toContain("overflow-auto");
	});

	it("switches to preview pane when the mobile Preview button is clicked", () => {
		render(<MarkdownEditor value="" onChange={() => {}} />);
		const buttons = screen.getAllByRole("button");
		// The mobile Preview toggle is a button with text 'Preview'
		const previewToggle = buttons.find((b) => b.textContent === "Preview");
		expect(previewToggle).toBeDefined();
		if (!previewToggle) throw new Error("Preview toggle not found");
		fireEvent.click(previewToggle);
		// After click the Edit button loses its active styles (class contains bg-transparent)
		const editToggle = buttons.find((b) => b.textContent === "Edit");
		expect(editToggle?.className).toContain("border-border");
	});
});

// ─── PROJ-566 / CD-294: label-forwarded toolbar activation ──────────────────

describe("MarkdownEditor — toolbar ignores label-forwarded clicks (PROJ-566)", () => {
	function boldButton(): HTMLButtonElement {
		return screen.getByTitle("Bold (Ctrl+B)") as HTMLButtonElement;
	}

	it("binds a wrapping label's implicit control to the Bold button (the bug's mechanism)", () => {
		const { container } = render(
			<label>
				Description
				<MarkdownEditor value="" onChange={() => {}} />
			</label>
		);
		const label = container.querySelector("label") as HTMLLabelElement;
		expect(label.control).toBe(boldButton());
	});

	it("does not run Bold for a click whose coordinates are outside the button", () => {
		const onChange = vi.fn();
		render(
			<label>
				Description
				<MarkdownEditor value="" onChange={onChange} />
			</label>
		);
		// jsdom does not implement <label>'s activation-behavior forwarding, so replay
		// what a real browser does: the same click, re-dispatched on the implicit
		// control, still carrying the coordinates of the tap in the editor body.
		fireEvent.click(boldButton(), { clientX: 120, clientY: 300, detail: 1 });

		expect(onChange).not.toHaveBeenCalled();
	});

	it("still runs Bold for a direct click on the button", () => {
		const onChange = vi.fn();
		render(<MarkdownEditor value="" onChange={onChange} />);
		// jsdom reports a zero-sized rect for every element, so (0,0) is "inside".
		fireEvent.click(boldButton(), { clientX: 0, clientY: 0, detail: 1 });

		expect(onChange).toHaveBeenCalledWith("****");
	});

	it("still runs Bold for keyboard activation (detail 0)", () => {
		const onChange = vi.fn();
		render(<MarkdownEditor value="" onChange={onChange} />);
		fireEvent.click(boldButton(), { clientX: 0, clientY: 0, detail: 0 });

		expect(onChange).toHaveBeenCalledWith("****");
	});
});

// ─── PROJ-431: mobile editing ────────────────────────────────────────────────

describe("MarkdownEditor — mobile ergonomics (PROJ-431)", () => {
	const source = readFileSync(join(__dirname, "MarkdownEditor.tsx"), "utf-8");

	// Toolbar buttons were ~24px tall (py-[2px] at 0.8rem), well under the 44px
	// accessible touch target. Desktop keeps the original compact sizing.
	it("gives toolbar buttons a 44px touch target on small screens only", () => {
		expect(source).toMatch(/min-w-\[44px\] min-h-\[44px\] sm:min-w-6 sm:min-h-6/);
	});

	it("gives the mobile Edit/Preview toggle a 44px touch target", () => {
		expect(source).toMatch(/min-h-\[44px\][^"]*px-\[14px\]/);
	});

	// Below 16px, iOS Safari zooms the viewport when the field takes focus, and the
	// viewport meta sets no maximum-scale.
	it("sets a 16px editor font on phones and restores 0.875rem from 640px up", () => {
		expect(source).toMatch(/fontSize:\s*"1rem"/);
		expect(source).toMatch(
			/"@media \(min-width: 640px\)":\s*\{\s*"\.cm-content":\s*\{\s*fontSize:\s*"0\.875rem"\s*\}/
		);
	});
});

// ─── PROJ-494: paste/drag-drop image upload ────────────────────────────────

function findCmContent(container: Element): HTMLElement {
	const el = container.querySelector(".cm-content");
	if (!el) throw new Error("cm-content not found");
	return el as HTMLElement;
}

describe("MarkdownEditor — inline image paste/drop (PROJ-494)", () => {
	it("mirrors the backend's INLINE_TYPES (SVG excluded)", () => {
		expect([...PASTE_IMAGE_TYPES].sort()).toEqual([
			"image/gif",
			"image/jpeg",
			"image/png",
			"image/webp",
		]);
	});

	it("uploads a pasted image via onImageFile and inserts markdown at the cursor", async () => {
		const onChange = vi.fn();
		const onImageFile = vi.fn().mockResolvedValue("/api/files/abc123");
		const { container } = render(
			<MarkdownEditor value="" onChange={onChange} onImageFile={onImageFile} />
		);
		const file = new File(["fake"], "screenshot.png", { type: "image/png" });
		const clipboardData = {
			items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
			files: [file],
			getData: () => "",
		};
		fireEvent.paste(findCmContent(container), { clipboardData });

		await waitFor(() => expect(onImageFile).toHaveBeenCalledWith(file));
		await waitFor(() =>
			expect(onChange).toHaveBeenCalledWith(
				expect.stringContaining("![screenshot.png](/api/files/abc123)")
			)
		);
	});

	it("ignores a pasted file whose type isn't an inline-renderable image", async () => {
		const onImageFile = vi.fn();
		const { container } = render(
			<MarkdownEditor value="" onChange={() => {}} onImageFile={onImageFile} />
		);
		const file = new File(["data"], "doc.pdf", { type: "application/pdf" });
		const clipboardData = {
			items: [{ kind: "file", type: "application/pdf", getAsFile: () => file }],
			files: [file],
			getData: () => "",
		};
		fireEvent.paste(findCmContent(container), { clipboardData });

		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onImageFile).not.toHaveBeenCalled();
	});

	it("does not intercept paste when onImageFile is not provided", () => {
		const { container } = render(<MarkdownEditor value="" onChange={() => {}} />);
		const file = new File(["fake"], "a.png", { type: "image/png" });
		const clipboardData = {
			items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
			files: [file],
			getData: () => "",
		};
		expect(() => fireEvent.paste(findCmContent(container), { clipboardData })).not.toThrow();
	});

	it("uploads a dropped image via onImageFile and inserts markdown", async () => {
		const onChange = vi.fn();
		const onImageFile = vi.fn().mockResolvedValue("/api/files/xyz789");
		const { container } = render(
			<MarkdownEditor value="" onChange={onChange} onImageFile={onImageFile} />
		);
		const file = new File(["fake"], "drop.gif", { type: "image/gif" });
		const dataTransfer = { files: [file], items: [], getData: () => "" };
		fireEvent.drop(findCmContent(container), { dataTransfer, clientX: 0, clientY: 0 });

		await waitFor(() => expect(onImageFile).toHaveBeenCalledWith(file));
		await waitFor(() =>
			expect(onChange).toHaveBeenCalledWith(
				expect.stringContaining("![drop.gif](/api/files/xyz789)")
			)
		);
	});

	it("ignores a dropped file whose type isn't an inline-renderable image", async () => {
		const onImageFile = vi.fn();
		const { container } = render(
			<MarkdownEditor value="" onChange={() => {}} onImageFile={onImageFile} />
		);
		const file = new File(["data"], "doc.zip", { type: "application/zip" });
		const dataTransfer = { files: [file], items: [], getData: () => "" };
		fireEvent.drop(findCmContent(container), { dataTransfer, clientX: 0, clientY: 0 });

		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onImageFile).not.toHaveBeenCalled();
	});
});

// ─── PROJ-1036: paste a URL → link card, with a popover to make it a link ──

describe("MarkdownEditor — pasted links (PROJ-1036)", () => {
	const url = "https://example.com/post";

	function pasteText(container: Element, text: string) {
		const clipboardData = { items: [], files: [], getData: () => text };
		fireEvent.paste(findCmContent(container), { clipboardData });
	}

	beforeEach(() => {
		clearLinkPreviewCache();
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						url,
						kind: "external",
						title: "A Post",
						description: null,
						image: null,
						siteName: "Example",
						ref: null,
						status: null,
					}),
					{ status: 200, headers: { "content-type": "application/json" } }
				)
			)
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("inserts a pasted URL as a card and offers to make it a link", async () => {
		const onChange = vi.fn();
		const { container } = render(<MarkdownEditor value="" onChange={onChange} />);
		pasteText(container, url);

		expect(onChange).toHaveBeenLastCalledWith(url);
		const toolbar = await screen.findByRole("toolbar", { name: "Pasted link" });
		expect(toolbar.textContent).toContain("Card");

		fireEvent.click(within(toolbar).getByRole("button", { name: "Link" }));
		await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`[A Post](${url})`));
		expect(screen.queryByRole("toolbar", { name: "Pasted link" })).toBeNull();
	});

	it("puts the card on its own paragraph and restores the sentence when made a link", async () => {
		const onChange = vi.fn();
		const { container } = render(<MarkdownEditor value="see " onChange={onChange} />);
		fireEvent.keyDown(findCmContent(container), { key: "End", ctrlKey: true });
		pasteText(container, url);
		expect(onChange).toHaveBeenLastCalledWith(`see \n\n${url}`);

		const toolbar = await screen.findByRole("toolbar", { name: "Pasted link" });
		fireEvent.click(within(toolbar).getByRole("button", { name: "Link" }));
		await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`see [A Post](${url})`));
	});

	it("shows a bare URL as a card in the preview once typing pauses", async () => {
		vi.useFakeTimers();
		try {
			const { container } = render(<MarkdownEditor value={url} onChange={() => {}} />);
			// The preview waits 200 ms to render, then 800 ms to look new links up.
			await vi.advanceTimersByTimeAsync(2000);
			expect(container.querySelector(".link-card__title")?.textContent).toBe("A Post");
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps the card when the popover is dismissed with Card or Escape", async () => {
		const onChange = vi.fn();
		const { container } = render(<MarkdownEditor value="" onChange={onChange} />);
		pasteText(container, url);
		fireEvent.click(await screen.findByRole("button", { name: "Card" }));
		expect(screen.queryByRole("toolbar", { name: "Pasted link" })).toBeNull();

		pasteText(container, url);
		await screen.findByRole("toolbar", { name: "Pasted link" });
		fireEvent.keyDown(findCmContent(container), { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Pasted link" })).toBeNull());
		expect(String(onChange.mock.lastCall?.[0])).not.toContain("](");
	});

	it("leaves a URL pasted inside a code block alone", () => {
		const onChange = vi.fn();
		const { container } = render(<MarkdownEditor value={"```\n"} onChange={onChange} />);
		fireEvent.keyDown(findCmContent(container), { key: "End", ctrlKey: true });
		pasteText(container, url);
		expect(screen.queryByRole("toolbar", { name: "Pasted link" })).toBeNull();
	});
});

describe("MarkdownEditor — controlled value sync (PROJ-1136)", () => {
	function Controlled({ initial = "" }: { initial?: string }) {
		const [value, setValue] = useState(initial);
		return (
			<>
				<MarkdownEditor value={value} onChange={setValue} />
				<button type="button" onClick={() => setValue("reset")}>
					reset
				</button>
			</>
		);
	}

	function viewOf(container: Element): EditorView {
		const view = EditorView.findFromDOM(findCmContent(container));
		if (!view) throw new Error("no EditorView");
		return view;
	}

	async function flushRender() {
		for (let i = 0; i < 3; i++) await Promise.resolve();
	}

	it("keeps a keystroke that lands before the previous keystroke's echo has synced", async () => {
		const { container } = render(<Controlled />);
		const view = viewOf(container);

		view.dispatch({ changes: { from: 0, insert: "h" } });
		await flushRender();
		view.dispatch({ changes: { from: view.state.doc.length, insert: "e" } });
		await flushRender();
		view.dispatch({ changes: { from: view.state.doc.length, insert: "y" } });
		await new Promise((resolve) => setTimeout(resolve, 150));

		expect(view.state.doc.toString()).toBe("hey");
	});

	it("still applies a genuinely external value change", async () => {
		const { container } = render(<Controlled initial="draft" />);
		const view = viewOf(container);

		view.dispatch({ changes: { from: view.state.doc.length, insert: "!" } });
		await new Promise((resolve) => setTimeout(resolve, 150));
		fireEvent.click(screen.getByRole("button", { name: "reset" }));

		await waitFor(() => expect(view.state.doc.toString()).toBe("reset"));
	});
});

describe("MarkdownEditor — accessible name updates", () => {
	function viewOf(container: Element): EditorView {
		const view = EditorView.findFromDOM(findCmContent(container));
		if (!view) throw new Error("no EditorView");
		return view;
	}

	async function flushRender() {
		for (let i = 0; i < 3; i++) await Promise.resolve();
	}

	it("reconfigures aria-label while preserving the draft, selection and undo history", async () => {
		const { container, rerender } = render(
			<MarkdownEditor value="İş taslağı" onChange={() => {}} ariaLabel="Add a comment" />
		);
		const view = viewOf(container);
		view.dispatch({ changes: { from: view.state.doc.length, insert: "!" } });
		view.dispatch({ selection: { anchor: 2 } });
		await flushRender();

		expect(view.state.doc.toString()).toBe("İş taslağı!");
		expect(view.state.selection.main.anchor).toBe(2);

		rerender(<MarkdownEditor value="İş taslağı" onChange={() => {}} ariaLabel="Yorum ekle" />);
		await flushRender();

		expect(findCmContent(container).getAttribute("aria-label")).toBe("Yorum ekle");
		expect(view.state.doc.toString()).toBe("İş taslağı!");
		expect(view.state.selection.main.anchor).toBe(2);

		undo({ state: view.state, dispatch: (tr) => view.dispatch(tr) });
		expect(view.state.doc.toString()).toBe("İş taslağı");
	});
});
