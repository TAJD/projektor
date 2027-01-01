import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { splitBlocks } from "./blocks";

const AWKWARD: Record<string, string> = {
	"frontmatter, leading blank lines, no final newline":
		"---\ntitle: x\n---\n\n\n# Heading\n\nLast line without a newline",
	"frontmatter alone": "---\ntitle: x\n---",
	"Windows line endings": "# One\r\n\r\nTwo\r\nlines.\r\n\r\n- a\r\n- b\r\n",
	"mixed line endings": "one\r\n\r\ntwo\n\nthree\rfour\r\n",
	"leading and trailing blank lines": "\n\n\ntext\n\n\n\n",
	"blank lines with spaces": "one\n   \n\t\ntwo\n  \n",
	"only blank lines": "\n\n",
	"trailing spaces": "a line with spaces   ",
	empty: "",
	"blocks with no blank line between": "# Title\nText\n- item\n> quote\n```js\ncode\n```\nafter\n",
	"unclosed fence": "before\n\n```js\nconst a = 1;\n",
	"unclosed comment": "before\n\n<!-- never closed\n",
	"link definitions, one repeated":
		"[a] and [b].\n\n[a]: https://a.test\n[a]: https://other.test\n[b]: /b\n",
	"setext headings and odd rules": "Title\n=====\n\nSub\n---\n\n***\n\n___\n",
	"indented code and tabs": "para\n\n\tcode with tab\n\n    more code\n\n-\titem\n\tcontinued\n",
	"nested and loose lists": "* a\n\n  b\n* c\n    1. d\n    2. e\n\n3) three\n4) four\n",
	"task list": "- [ ] open\n- [x] done\n  - [ ] nested\n",
	"table with escapes": "| a \\| b | [l](/x) |\n|:--|--:|\n| `\\|` | 2 |\n",
	"HTML and comments":
		"<details>\n<summary>s</summary>\n\ninside\n\n</details>\n\ntext <!-- hidden --> more <kbd>K</kbd>\n",
	"entities and escapes": "5 < 6 &amp; 7 > 2, \\*not bold\\*, a_b_c, [x] ~y~\n\n&copy; 2027\n",
	"wikilinks and images": "See [[Home]] and [[Other page|that one]], ![alt](/a.png).\n",
	"marks across lines": "**bold\nover two lines** and _under\nscore_  \nhard break\\\nagain\n",
	mermaid: "```mermaid\ngraph LR\n  A --> B\n```\n",
	quotes: "> one\n> two\n>\n> - three\n> > four\n",
	"domains and addresses": "See example.com, www.example.org and a@example.com.\n",
};

const root = resolve(process.cwd(), "../..");

const tracked = execFileSync("git", ["ls-files", "*.md", "*.mdx"], { cwd: root })
	.toString()
	.trim()
	.split("\n")
	.map((file): [string, string] => [file, readFileSync(resolve(root, file), "utf8")]);

export const documents: [string, string][] = [...Object.entries(AWKWARD), ...tracked];

const CHUNK = 20;

/** Every document in runs of blocks small enough for one test each. */
export const chunks = documents.flatMap(([name, md]) => {
	const count = splitBlocks(md.replace(/\r\n?/g, "\n")).blocks.length;
	return Array.from({ length: Math.ceil(count / CHUNK) }, (_, i) => ({
		name,
		md,
		from: i * CHUNK,
		to: Math.min(count, (i + 1) * CHUNK),
	}));
});
