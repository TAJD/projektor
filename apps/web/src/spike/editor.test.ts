// @vitest-environment jsdom
import { expect, test } from "vitest";
import { mountEditor } from "./editor";

test("opening a page does not turn a bare domain into a link", () => {
	const md = "# Notes on example.com\n\nSee www.example.org for more.\n";
	const host = document.body.appendChild(document.createElement("div"));
	const mounted = mountEditor(host, md, []);
	expect(mounted.markdown()).toBe(md);
	mounted.editor.destroy();
});
