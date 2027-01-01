import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import type { Editor } from "@tiptap/core";
import { useState } from "preact/hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Loaded here, so that no test waits for it.
import "../../block-editor";
import { ContentEditor } from "./ContentEditor";

const blocks = vi.hoisted(() => ({ broken: false }));

vi.mock("../../block-editor", async (load) => {
	const actual = await load<typeof import("../../block-editor")>();
	return {
		createBlockEditor: (...args: Parameters<typeof actual.createBlockEditor>) => {
			if (blocks.broken) throw new Error("no editor today");
			return actual.createBlockEditor(...args);
		},
	};
});

vi.mock("./context", () => ({
	useWiki: () => ({ wikiPages: [{ id: "h", title: "Home", slug: "home" }] }),
}));

vi.mock("../LazyMarkdownEditor", () => ({
	default: (props: { value: string; onChange: (v: string) => void }) => (
		<textarea
			aria-label="Markdown editor"
			value={props.value}
			onInput={(e) => props.onChange(e.currentTarget.value)}
		/>
	),
}));

const PAGE = "# Tools\n\n* spade\n* rake\n\nSharpen   the shears.\n";

function open(initial = PAGE) {
	const changes = vi.fn();
	let setValue: (value: string) => void = () => {};
	function Host() {
		const [value, set] = useState(initial);
		setValue = set;
		return (
			<ContentEditor
				value={value}
				onChange={(next) => {
					changes(next);
					set(next);
				}}
			/>
		);
	}
	render(<Host />);
	return { changes, setValue: (value: string) => act(() => setValue(value)) };
}

const blockText = () => screen.findByRole("textbox", { name: "Page content" });
const markdownText = () =>
	screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Markdown editor" });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

async function typeAtEnd(text: string) {
	const { editor } = (await blockText()) as HTMLElement & { editor: Editor };
	act(() => {
		editor.commands.insertContentAt(editor.state.doc.content.size - 1, text);
	});
}

beforeEach(() => {
	blocks.broken = false;
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("a page's text in the block editor (PROJ-1330)", () => {
	it("reports nothing when opened, looked at as Markdown and closed", async () => {
		const { changes } = open();
		await blockText();
		click("Edit as Markdown");
		expect((await markdownText()).value).toBe(PAGE);
		click("Edit as blocks");
		await blockText();
		cleanup();
		expect(changes).not.toHaveBeenCalled();
	});

	it("changes only the block that was edited", async () => {
		const { changes } = open();
		await typeAtEnd(" Twice.");
		expect(changes).toHaveBeenLastCalledWith(
			"# Tools\n\n* spade\n* rake\n\nSharpen   the shears. Twice.\n"
		);
	});

	it("keeps unsaved changes when switching either way", async () => {
		open();
		await typeAtEnd(" Twice.");
		click("Edit as Markdown");
		const area = await markdownText();
		expect(area.value).toContain("shears. Twice.");
		fireEvent.input(area, { target: { value: "Only this." } });
		click("Edit as blocks");
		expect((await blockText()).textContent).toBe("Only this.");
	});

	it("shows a draft restored after it opened", async () => {
		const { changes, setValue } = open();
		await blockText();
		setValue("From my other device.");
		expect((await blockText()).textContent).toBe("From my other device.");
		expect(changes).not.toHaveBeenCalled();
	});

	it("keeps its place while its own changes come back", async () => {
		open();
		const before = await blockText();
		await typeAtEnd(" One.");
		await typeAtEnd(" Two.");
		expect(await blockText()).toBe(before);
		expect(before.textContent).toContain("One. Two.");
	});

	it("falls back to Markdown when the editor cannot open", async () => {
		blocks.broken = true;
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { changes } = open();
		const area = await markdownText();
		expect(area.value).toBe(PAGE);
		await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/couldn't open/));
		fireEvent.input(area, { target: { value: "Still works." } });
		expect(changes).toHaveBeenLastCalledWith("Still works.");
	});
});
