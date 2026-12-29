// @vitest-environment jsdom
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { getSchema } from "@tiptap/core";
import { Transform } from "@tiptap/pm/transform";
import { afterAll, expect, test } from "vitest";
import { contentExtensions, joinBlocks, makeManager, PageSource, splitBlocks } from "./blocks";

const root = resolve(process.cwd(), "../..");
const files = execSync("git ls-files *.md *.mdx", { cwd: root }).toString().trim().split("\n");
const read = (f: string) => readFileSync(resolve(root, f), "utf8").replace(/\r\n/g, "\n");
const schema = getSchema(contentExtensions);
const manager = makeManager();

const kinds: Record<string, Record<string, number>> = {};
const samples: string[] = [];

const typeOf = (src: string) => {
	const patterns: [string, RegExp][] = [
		["code", /^\s*(```|~~~)/],
		["table", /^\s*\|/],
		["heading", /^\s*#/],
		["tasks", /^\s*[-*+] \[[ x]\]/],
		["list", /^\s*([-*+]|\d+[.)]) /],
		["quote", /^\s*>/],
		["html", /^\s*</],
	];
	return patterns.find(([, re]) => re.test(src))?.[0] ?? "text";
};

test.each(files)("%s opens and saves unchanged", (f) => {
	const md = read(f);
	expect(joinBlocks(splitBlocks(md))).toBe(md);
	const page = new PageSource(manager, schema, md);
	expect(page.toMarkdown(schema.nodeFromJSON(page.json))).toBe(md);
	for (const r of page.report) {
		const type = typeOf(r.src);
		const k = r.raw ?? (r.out === r.src ? "exact" : "restyled");
		kinds[type] ??= {};
		kinds[type][k] = (kinds[type][k] ?? 0) + 1;
		if (type !== "table" && type !== "html" && k !== "exact")
			samples.push(`${k} ${type} ${f}\n${r.src}\n---->\n${r.out}\n${r.error ?? ""}`);
	}
});

let edits = 0;

test.each(files)("%s: editing one block leaves the others alone", (f) => {
	const md = read(f);
	const page = new PageSource(manager, schema, md);
	const doc = schema.nodeFromJSON(page.json);
	const { prefix, blocks } = page.source;
	let before = prefix;
	doc.forEach((node, offset, i) => {
		const own = blocks[i].src;
		const after = md.slice(before.length + own.length).trimStart();
		if (node.type.name !== "rawBlock" && node.type.name !== "horizontalRule") {
			let at = -1;
			node.descendants((n, pos) => {
				if (at < 0 && n.isText) at = pos;
				return at < 0;
			});
			if (node.isTextblock && at < 0) at = 0;
			const tr = new Transform(doc).insert(offset + 1 + at, schema.text("EDITED "));
			const out = page.toMarkdown(tr.doc);
			expect(out.startsWith(before.trimEnd())).toBe(true);
			expect(out.endsWith(after)).toBe(true);
			expect(out.split("EDITED")).toHaveLength(2);
			edits++;
		}
		before += own + blocks[i].gap;
	});
});

afterAll(() => {
	if (process.env.SPIKE_OUT)
		writeFileSync(
			process.env.SPIKE_OUT,
			JSON.stringify([`counts\n${JSON.stringify(kinds)} edits ${edits}\n---->\n`, ...samples])
		);
});
