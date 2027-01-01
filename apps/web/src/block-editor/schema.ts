import { Extension, type Extensions, type JSONContent, mergeAttributes, Node } from "@tiptap/core";
import { Code } from "@tiptap/extension-code";
import { Heading } from "@tiptap/extension-heading";
import Image from "@tiptap/extension-image";
import { BulletList, ListItem, OrderedList, TaskItem, TaskList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import StarterKit from "@tiptap/starter-kit";
import { tableExtensions } from "./table-schema";

export const WikiLink = Node.create({
	name: "wikilink",
	group: "inline",
	inline: true,
	atom: true,
	addAttributes: () => ({
		title: {
			default: "",
			parseHTML: (el) => el.getAttribute("data-wikilink"),
			renderHTML: () => ({}),
		},
		label: {
			default: null,
			parseHTML: (el) => el.getAttribute("data-label"),
			renderHTML: ({ label }) => (label ? { "data-label": label } : {}),
		},
	}),
	parseHTML: () => [{ tag: "span[data-wikilink]" }],
	renderHTML: ({ node, HTMLAttributes }) => [
		"span",
		mergeAttributes(HTMLAttributes, { "data-wikilink": node.attrs.title, class: "be-wikilink" }),
		node.attrs.label ?? node.attrs.title,
	],
	renderText: ({ node }) => node.attrs.label ?? node.attrs.title,
	markdownTokenName: "wikilink",
	markdownTokenizer: {
		name: "wikilink",
		level: "inline",
		start: (src: string) => src.indexOf("[["),
		tokenize: (src: string) => {
			const m = /^\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]/.exec(src);
			return m ? { type: "wikilink", raw: m[0], title: m[1], label: m[2] ?? null } : undefined;
		},
	},
	parseMarkdown: (token) => ({
		type: "wikilink",
		attrs: { title: token.title, label: token.label },
	}),
	renderMarkdown: (node) =>
		`[[${node.attrs?.title}${node.attrs?.label ? `|${node.attrs.label}` : ""}]]`,
});

/** A block the visual editor can't hold safely: shown rendered, edited as Markdown. */
export const RawBlock = Node.create({
	name: "rawBlock",
	group: "block",
	atom: true,
	defining: true,
	addAttributes: () => ({
		src: {
			default: "",
			parseHTML: (el) => el.getAttribute("data-raw-block"),
			renderHTML: ({ src }) => ({ "data-raw-block": src }),
		},
	}),
	parseHTML: () => [{ tag: "div[data-raw-block]" }],
	renderHTML: ({ HTMLAttributes }) => ["div", HTMLAttributes],
	renderMarkdown: (node) => node.attrs?.src ?? "",
});

/** A line break in the source that readers see as a space. */
const SoftBreak = Node.create({
	name: "softBreak",
	group: "inline",
	inline: true,
	selectable: false,
	linebreakReplacement: false,
	parseHTML: () => [{ tag: "span[data-soft-break]" }],
	renderHTML: () => ["span", { "data-soft-break": "" }, " "],
	renderText: () => " ",
	renderMarkdown: () => "\n",
});

const listStyle = {
	loose: { default: false, rendered: false },
	bullet: { default: "-", rendered: false },
};
const list = {
	addAttributes(this: { parent?: () => Record<string, unknown> }) {
		return { ...this.parent?.(), ...listStyle };
	},
	renderMarkdown: (
		node: JSONContent,
		h: { renderChildren: (n: JSONContent[], separator?: string) => string }
	) => h.renderChildren(node.content ?? [], node.attrs?.loose ? "\n\n" : "\n"),
};

const Item = ListItem.extend({
	renderMarkdown: (node, h, ctx) => {
		const parent = ctx.meta?.parentAttrs ?? {};
		const marker =
			ctx.parentType === "orderedList"
				? `${(parent.start ?? 1) + (ctx.index ?? 0)}. `
				: `${parent.bullet ?? "-"} `;
		const body = (node.content ?? [])
			.map((child, i) => {
				const tight = !parent.loose && /List$/.test(child.type ?? "");
				return (i ? (tight ? "\n" : "\n\n") : "") + h.renderChildren([child]);
			})
			.join("");
		return marker + body.replace(/\n(?=[^\n])/g, `\n${" ".repeat(marker.length)}`);
	},
});

// The serializer leaves these as they are, so typed text would come back as a list,
// heading, quote, table, rule or code block.
const LINE_START =
	/^[ \t]*(#{1,6}(?=[ \t]|$)|[-+*](?=[ \t]|$)|>|\||(?:=+|-+|\*{3,}|_{3,})(?=[ \t]*$))?/gm;

type Render = (node: JSONContent, ...rest: unknown[]) => string;
const renderParagraph = Paragraph.config.renderMarkdown as unknown as Render;
const renderImage = Image.config.renderMarkdown as unknown as Render;
const renderHeading = Heading.config.renderMarkdown as unknown as Render;

const SafeParagraph = Paragraph.extend({
	renderMarkdown: (node, ...rest) => {
		const text = renderParagraph(node, ...rest);
		// A table cell's text never starts a line.
		if (node.attrs?.inCell) return text;
		return text
			.replace(LINE_START, (_, syntax) => (syntax ? `\\${syntax}` : ""))
			.replace(/^(\d{1,9})([.)])(?=[ \t]|$)/gm, "$1\\$2");
	},
});

const SafeImage = Image.extend({
	renderMarkdown: (node, ...rest) => {
		const alt = String(node.attrs?.alt ?? "").replace(/[[\]]/g, "\\$&");
		return renderImage({ ...node, attrs: { ...node.attrs, alt } }, ...rest);
	},
});

/** As Tiptap's, plus tables, which are only allowed at the top level. */
const Doc = Node.create({
	name: "doc",
	topNode: true,
	content: "(block | table)+",
	renderMarkdown: (node, h) => h.renderChildren(node.content ?? [], "\n\n"),
});

const SafeHeading = Heading.extend({
	renderMarkdown: (node, ...rest) => renderHeading(node, ...rest).replace(/ (#+)$/, " \\$1"),
});

/** Remembers which source block a top-level node came from. */
const SourceId = Extension.create({
	name: "sourceId",
	addGlobalAttributes: () => [
		{
			types: [
				"paragraph",
				"heading",
				"bulletList",
				"orderedList",
				"taskList",
				"blockquote",
				"codeBlock",
				"horizontalRule",
				"rawBlock",
				"table",
			],
			attributes: { sid: { default: null, rendered: false } },
		},
	],
});

export function contentExtensions(
	options: { rawBlock?: Node; checkboxLabel?: (task: { textContent: string }) => string } = {}
): Extensions {
	return [
		Doc,
		StarterKit.configure({
			document: false,
			// Linking as you type would turn names such as AGENTS.md into web addresses.
			link: {
				openOnClick: false,
				autolink: false,
				shouldAutoLink: (url: string) => /^https?:\/\//i.test(url),
			},
			underline: false,
			trailingNode: false,
			code: false,
			bulletList: false,
			orderedList: false,
			listItem: false,
			paragraph: false,
			heading: false,
			// Deep enough that undo reaches the text the page was opened with.
			undoRedo: { depth: 10_000 },
		}),
		BulletList.extend(list as never),
		OrderedList.extend(list as never),
		Item,
		SoftBreak,
		SafeParagraph,
		SafeHeading,
		SafeImage.configure({ inline: true }),
		Code.extend({ excludes: "" }),
		TaskList,
		TaskItem.configure({
			nested: true,
			a11y: options.checkboxLabel && { checkboxLabel: options.checkboxLabel },
		}),
		WikiLink,
		...tableExtensions(),
		options.rawBlock ?? RawBlock,
		SourceId,
	];
}
