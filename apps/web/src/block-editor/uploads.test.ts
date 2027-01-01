import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type BlockEditor, createBlockEditor, type Upload } from "./index";

let mounted: BlockEditor | undefined;

afterEach(() => {
	mounted?.destroy();
	mounted = undefined;
	document.body.replaceChildren();
});

const png = (name = "plan.png") => new File(["x"], name, { type: "image/png" });
const pdf = new File(["x"], "terms.pdf", { type: "application/pdf" });

/** An upload that waits to be told how it went. */
function waiting() {
	const calls: { file: File; done: (url: string) => void; fail: (reason: string) => void }[] = [];
	const upload: Upload = (file) =>
		new Promise((resolve, reject) => {
			calls.push({ file, done: resolve, fail: (reason) => reject(new Error(reason)) });
		});
	return { calls, upload };
}

const instant: Upload = async (file) => `/api/files/${file.name}`;

function open(markdown: string, upload?: Upload) {
	const host = document.body.appendChild(document.createElement("div"));
	const onChange = vi.fn();
	mounted = createBlockEditor(host, { markdown, pages: [], upload, onChange });
	const content = host.querySelector(".ProseMirror") as HTMLElement & { editor: Editor };
	const send = (type: "paste" | "drop", files: File[], html = "") => {
		const event = new Event(type, { bubbles: true, cancelable: true });
		const data = {
			files,
			types: ["Files"],
			getData: (kind: string) => (kind === "text/html" ? html : ""),
		};
		Object.assign(event, { clipboardData: data, dataTransfer: data, clientX: 0, clientY: 0 });
		content.dispatchEvent(event);
		return event;
	};
	const byName = (name: string) =>
		[...host.querySelectorAll<HTMLElement>("button")].find(
			(node) => node.textContent === name && !node.hidden
		);
	return {
		host,
		content,
		editor: content.editor,
		markdown: mounted.markdown,
		onChange,
		send,
		byName,
	};
}

/** The caret after `text`. */
function caretAfter(editor: Editor, text: string) {
	editor.state.doc.descendants((node, pos) => {
		const at = node.isText ? (node.text ?? "").indexOf(text) : -1;
		if (at >= 0) editor.commands.setTextSelection(pos + at + text.length);
	});
}

describe("adding files", () => {
	test("a pasted image lands at the caret", async () => {
		const { editor, markdown, send } = open("One two", instant);
		caretAfter(editor, "One ");
		expect(send("paste", [png()]).defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(markdown()).toBe("One ![plan.png](/api/files/plan.png)two"));
	});

	test("another kind of file becomes a link, and several keep their order", async () => {
		const { markdown, send } = open("", instant);
		send("paste", [pdf, png("a.png"), png("b.png")]);
		await vi.waitFor(() =>
			expect(markdown()).toBe(
				"[terms.pdf](/api/files/terms.pdf) ![a.png](/api/files/a.png) ![b.png](/api/files/b.png)"
			)
		);
	});

	test("typing goes on meanwhile, and the image stays where it was put", async () => {
		const { calls, upload } = waiting();
		const { host, editor, markdown, send, onChange } = open("First.\n\nSecond.", upload);
		caretAfter(editor, "Second.");
		send("paste", [png()]);
		expect(host.querySelector(".be-uploading")?.textContent).toBe("Uploading plan.png…");
		expect(onChange).not.toHaveBeenCalled();
		editor.commands.insertContent(" Typed.");
		editor.commands.insertContentAt(1, "Above. ");
		expect(markdown()).toBe("Above. First.\n\nSecond. Typed.");
		calls[0].done("/f");
		await vi.waitFor(() =>
			expect(markdown()).toBe("Above. First.\n\nSecond.![plan.png](/f) Typed.")
		);
		expect(host.querySelector(".be-uploading")).toBeNull();
	});

	test("one undo removes the image and nothing else", async () => {
		const { calls, upload } = waiting();
		const { editor, markdown, send } = open("Text", upload);
		caretAfter(editor, "Text");
		editor.commands.insertContent(" before");
		send("paste", [png()]);
		editor.commands.insertContent(" during");
		calls[0].done("/f");
		await vi.waitFor(() => expect(markdown()).toContain("/f"));
		editor.commands.insertContent(" after");
		editor.commands.undo();
		expect(markdown()).toContain("/f");
		editor.commands.undo();
		expect(markdown()).toBe("Text before during");
	});

	test("a failure says why, leaves the page alone and can be tried again", async () => {
		const { calls, upload } = waiting();
		const { host, editor, markdown, send, byName, onChange } = open("Text", upload);
		caretAfter(editor, "Text");
		send("paste", [png()]);
		calls[0].fail("File too large (max 50 MB)");
		await vi.waitFor(() =>
			expect(host.querySelector(".be-notice p")?.textContent).toBe(
				"Couldn't add plan.png: File too large (max 50 MB)"
			)
		);
		expect(host.querySelector(".be-uploading")).toBeNull();
		expect(onChange).not.toHaveBeenCalled();
		editor.commands.insertContentAt(1, "More ");
		byName("Try again")?.click();
		expect(host.querySelector(".be-notice")).toBeNull();
		calls[1].done("/f");
		await vi.waitFor(() => expect(markdown()).toBe("More Text![plan.png](/f)"));
	});

	test("closing the editor during an upload changes nothing", async () => {
		const { calls, upload } = waiting();
		const { send, markdown, onChange } = open("Text", upload);
		send("paste", [png()]);
		expect(markdown()).toBe("Text");
		mounted?.destroy();
		mounted = undefined;
		calls[0].done("/f");
		await calls[0];
		await Promise.resolve();
		expect(onChange).not.toHaveBeenCalled();
	});

	test("goes below a block that can't hold it", async () => {
		const { editor, markdown, send } = open("```\ncode\n```\n\nAfter", instant);
		editor.commands.setTextSelection(3);
		send("paste", [png()]);
		await vi.waitFor(() =>
			expect(markdown()).toBe("```\ncode\n```\n\n![plan.png](/api/files/plan.png)\n\nAfter")
		);
	});

	test("text copied with a picture of itself is pasted as text", () => {
		const upload = vi.fn(instant);
		const { send } = open("", upload);
		send("paste", [png()], "<p>Words</p>");
		expect(upload).not.toHaveBeenCalled();
		send("paste", [png()], '<img src="https://example.com/a.png">');
		expect(upload).toHaveBeenCalledOnce();
	});

	test("dropping a file never leaves the page, even where files can't be stored yet", () => {
		const { host, editor, send, byName } = open("Text");
		// jsdom has no layout to find the place in.
		vi.spyOn(editor.view, "posAtCoords").mockReturnValue(null);
		expect(send("drop", [png()]).defaultPrevented).toBe(true);
		expect(host.querySelector('[role="alert"].be-notice')?.textContent).toContain(
			"once this page has been created"
		);
		expect(byName("Try again")).toBeUndefined();
		byName("Dismiss")?.click();
		expect(host.querySelector(".be-notice")).toBeNull();
	});

	test.each([
		["with", instant, 1],
		["without", undefined, 0],
	])("the / menu offers the file picker only %s somewhere to store it", async (_, upload, n) => {
		const { host, editor, markdown } = open("", upload);
		const input = host.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;
		const opened = vi.spyOn(input, "click").mockImplementation(() => {});
		editor.commands.insertContent("/image");
		const option = await vi.waitFor(() => {
			const found = document.querySelector<HTMLElement>('.be-menu [role="option"]');
			expect(found).not.toBeNull();
			return found as HTMLElement;
		});
		option.click();
		expect(opened).toHaveBeenCalledTimes(n);
		if (!n) return;
		Object.defineProperty(input, "files", { value: [png()] });
		input.dispatchEvent(new Event("change"));
		await vi.waitFor(() => expect(markdown()).toBe("![plan.png](/api/files/plan.png)"));
	});
});

describe("an image's description", () => {
	test("is edited from the toolbar while the image is selected", () => {
		const { host, editor, markdown, byName } = open("See ![old](/f) here", instant);
		expect(byName("Image description")).toBeUndefined();
		editor.commands.setNodeSelection(5);
		byName("Image description")?.click();
		const input = host.querySelector<HTMLInputElement>(
			".be-link-form:not([hidden]) input"
		) as HTMLInputElement;
		expect(input.value).toBe("old");
		input.value = "The new]\nplan\\";
		input.form?.requestSubmit();
		expect(markdown()).toBe("See ![The new\\]plan](/f) here");
		expect(editor.state.selection).toBeInstanceOf(NodeSelection);
		editor.commands.undo();
		expect(markdown()).toBe("See ![old](/f) here");
	});
});
