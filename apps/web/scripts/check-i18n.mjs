#!/usr/bin/env node
// Web i18n guard: fails when a new literal user-facing string in an Astro page or
// Preact island is not going through the shared catalog.
//
// Run from the repo root:
//   pnpm --filter @projektor/web check:i18n
//
// Scope and limits are documented in apps/docs/src/content/docs/contributing/i18n.md
// and in the source check's own comments below. This script is a repository tool; it
// is never imported by the browser bundle.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const webRoot = join(scriptDir, "..");
const srcRoot = join(webRoot, "src");
const allowlistPath = join(scriptDir, "i18n-allowlist.json");

// Resolve @astrojs/compiler through astro's dependency tree. pnpm does not hoist it
// into apps/web/node_modules, and adding it as a direct dependency would only be for
// this build-time check.
const require = createRequire(import.meta.url);
const astroRequire = createRequire(require.resolve("astro/package.json"));
const { parse: parseAstro } = astroRequire("@astrojs/compiler");

/** Attributes that are read by people (screen readers, tooltips, form hints). */
const USER_FACING_ATTRIBUTES = new Set([
	"aria-label",
	"aria-description",
	"aria-placeholder",
	"aria-roledescription",
	"aria-valuetext",
	"placeholder",
	"title",
	"alt",
	"label",
	"description",
	"emptyText",
	"ariaLabel",
	"confirmLabel",
	"cancelLabel",
	"hint",
	"tooltip",
	"message",
]);

/** Elements whose literal content is code, configuration or styles, not UI copy. */
const SKIP_ELEMENTS = new Set(["script", "style", "code", "pre", "kbd", "samp", "var"]);

/** Calls whose literal argument is normally shown to the user as an error/notice. */
const ERROR_SETTER = /^(?:setError|set[A-Z]\w*(?:Error|Message|Notice))$/;

const LETTER = /\p{L}/u;

function normalized(text) {
	return String(text ?? "")
		.replace(/\s+/g, " ")
		.trim();
}

function hasLetters(text) {
	return LETTER.test(text);
}

function areaForFile(filePath) {
	const file = filePath.split(sep).join("/");
	if (file.startsWith("src/pages/help.astro") || /GlossaryHelp|glossary-definitions/.test(file)) {
		return "help";
	}
	if (file.startsWith("src/pages/share/") || /ShareView/.test(file)) return "share";
	if (file.startsWith("src/pages/") || file.startsWith("src/layouts/")) return "pages";
	if (
		file.includes("/islands/ui/") ||
		/\/(MarkdownEditor|LazyMarkdownEditor|PublicShareLink|AccessPending|ApiHealth)\.tsx$/.test(file)
	) {
		return "ui";
	}
	if (file.includes("/islands/issue-list/") || /IssueList/.test(file) || file.includes("saved-views")) {
		return "issues";
	}
	if (file.includes("/quick-capture/")) return "quickCapture";
	if (/AccessRequests|RequestAccessPanel|WorkspaceHome/.test(file)) return "accessRequests";
	if (/IssueDetail(?:Parts)?\.tsx$/.test(file)) return "issueDetail";
	if (/IssueFeedbackSection|Feedback|feedback-format|NewSourceModal/.test(file)) return "feedback";
	if (file.includes("WikiPage")) return "wiki";
	if (
		/GroupManager|TokenManager|ResourceLimits|ConnectorManager|ConnectAgentGuide|ProjectTagSettings/.test(
			file
		)
	) {
		return "settings";
	}
	if (/ProjectList|ProjectLanding|ProjectAccess|MyIssues/.test(file)) return "projects";
	if (
		/SprintManager|EpicList|MetricsDashboard|metric-definitions|MetricHelp|ProjectFlowCharts|\/metrics\/|\/charts\//.test(
			file
		)
	) {
		return "planning";
	}
	if (file.includes("AccountMenu")) return "account";
	if (file.includes("ProjectNav")) return "pages";
	return "common";
}

function suggestedKey(filePath, text) {
	const area = areaForFile(filePath);
	const words = normalized(text)
		.replace(/[’']/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim()
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 5);
	if (words.length === 0) return `${area}.text`;
	const slug = words
		.map((word, index) => (index === 0 ? word : word[0].toUpperCase() + word.slice(1)))
		.join("");
	return `${area}.${slug}`;
}

function isAllowed(violation, allowlist) {
	return allowlist.some(
		(entry) =>
			entry.file === violation.file &&
			normalized(entry.text) === normalized(violation.text)
	);
}

function violation(filePath, sourceFile, position, kind, text, extra = {}) {
	const { line, character } = position;
	return {
		file: filePath.split(sep).join("/"),
		line: line + 1,
		column: character + 1,
		kind,
		text: normalized(text),
		suggestedKey: suggestedKey(filePath, text),
		...extra,
	};
}

function expressionText(node, sourceFile) {
	return node.getText(sourceFile);
}

/** True for a bare string/template-literal expression (not a call such as t("x")). */
function bareRenderedExpression(expressionTextValue) {
	const value = expressionTextValue.trim();
	if (/^"(?:[^"\\]|\\.)*"$/.test(value)) return { rendered: true, text: value.slice(1, -1) };
	if (/^'(?:[^'\\]|\\.)*'$/.test(value)) return { rendered: true, text: value.slice(1, -1) };
	if (/^`(?:[^`\\]|\\.)*`$/.test(value)) {
		// Template literals may contain ${...} expressions; those are runtime values,
		// not literal copy. Only the static text around them is a hardcoded string.
		return {
			rendered: true,
			text: value.slice(1, -1).replace(/\$\{[\s\S]*?\}/g, ""),
		};
	}
	return { rendered: false, text: "" };
}

const META_COPY_PROPERTIES = new Set(["og:title", "og:description", "twitter:title", "twitter:description"]);

function metaContentIsUserFacing(name, property) {
	return name === "description" || META_COPY_PROPERTIES.has(property);
}

function checkRenderedExpression(node, sourceFile, filePath, kind, extra = {}) {
	const violations = [];
	const text = expressionText(node, sourceFile);
	const bare = bareRenderedExpression(text);
	if (bare.rendered && hasLetters(bare.text)) {
		violations.push(violation(filePath, sourceFile, sourceFile.getLineAndCharacterOfPosition(node.getStart()), kind, bare.text, extra));
		return violations;
	}
	if (ts.isConditionalExpression(node)) {
		violations.push(...checkRenderedExpression(node.whenTrue, sourceFile, filePath, kind, extra));
		violations.push(...checkRenderedExpression(node.whenFalse, sourceFile, filePath, kind, extra));
		return violations;
	}
	if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) {
		violations.push(...checkRenderedExpression(node.expression, sourceFile, filePath, kind, extra));
		return violations;
	}
	if (
		ts.isBinaryExpression(node) &&
		(node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
			node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
			node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
	) {
		if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
			violations.push(...checkRenderedExpression(node.right, sourceFile, filePath, kind, extra));
		} else {
			violations.push(...checkRenderedExpression(node.left, sourceFile, filePath, kind, extra));
			violations.push(...checkRenderedExpression(node.right, sourceFile, filePath, kind, extra));
		}
		return violations;
	}
	if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
		// String concatenation that includes literal copy: `"Delete " + name`.
		for (const side of [node.left, node.right]) {
			if (
				(ts.isStringLiteral(side) || ts.isNoSubstitutionTemplateLiteral(side)) &&
				hasLetters(side.text)
			) {
				violations.push(
					violation(filePath, sourceFile, sourceFile.getLineAndCharacterOfPosition(node.getStart()), kind, node.getText(sourceFile), extra)
				);
				break;
			}
			if (ts.isTemplateExpression(side)) {
				const quasi = [side.head, ...side.templateSpans.map((span) => span.literal)]
					.map((part) => part.text)
					.join(" ");
				if (hasLetters(quasi)) {
					violations.push(
						violation(filePath, sourceFile, sourceFile.getLineAndCharacterOfPosition(node.getStart()), kind, node.getText(sourceFile), extra)
					);
					break;
				}
			}
		}
	}
	return violations;
}

function scanTsx(filePath, source, allowlist) {
	const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
	const violations = [];

	function skippedByTag(node) {
		let current = node.parent;
		while (current) {
			if (ts.isJsxElement(current)) {
				const name = current.openingElement.tagName.getText(sourceFile);
				if (SKIP_ELEMENTS.has(name)) return true;
			}
			if (ts.isJsxSelfClosingElement(current)) {
				if (SKIP_ELEMENTS.has(current.tagName.getText(sourceFile))) return true;
			}
			current = current.parent;
		}
		return false;
	}

	function visit(node) {
		if (ts.isJsxText(node)) {
			const text = normalized(node.text);
			if (hasLetters(text) && !skippedByTag(node)) {
				const found = violation(
					filePath,
					sourceFile,
					sourceFile.getLineAndCharacterOfPosition(node.getStart()),
					"text",
					text
				);
				if (!isAllowed(found, allowlist)) violations.push(found);
			}
			return;
		}

		if (ts.isJsxAttribute(node)) {
			const name = node.name.getText(sourceFile);
			const owner = ts.isJsxAttributes(node.parent) ? node.parent.parent : node.parent;
			const elementName = ts.isJsxOpeningElement(owner) || ts.isJsxSelfClosingElement(owner)
				? owner.tagName.getText(sourceFile)
				: "";
			let isMetaContent = false;
			if (
				name === "content" &&
				elementName === "meta" &&
				(ts.isJsxOpeningElement(owner) || ts.isJsxSelfClosingElement(owner))
			) {
				const attrs = owner.attributes.properties;
				const stringValue = (attrName) => {
					const attr = attrs.find(
						(candidate) =>
							ts.isJsxAttribute(candidate) &&
							candidate.name.getText(sourceFile) === attrName &&
							candidate.initializer &&
							ts.isStringLiteral(candidate.initializer)
					);
					return attr && ts.isJsxAttribute(attr) && attr.initializer && ts.isStringLiteral(attr.initializer)
						? attr.initializer.text
						: "";
				};
				isMetaContent = metaContentIsUserFacing(stringValue("name"), stringValue("property"));
			}
			const isLoadingText = name === "text" && elementName === "Loading";
			if (
				(USER_FACING_ATTRIBUTES.has(name) || isLoadingText || isMetaContent) &&
				!skippedByTag(node.parent)
			) {
				const initializer = node.initializer;
				if (initializer && ts.isStringLiteral(initializer) && hasLetters(initializer.text)) {
					const found = violation(
						filePath,
						sourceFile,
						sourceFile.getLineAndCharacterOfPosition(node.getStart()),
						"attribute",
						initializer.text,
						{ attribute: name }
					);
					if (!isAllowed(found, allowlist)) violations.push(found);
				} else if (initializer && ts.isJsxExpression(initializer) && initializer.expression) {
					for (const found of checkRenderedExpression(
						initializer.expression,
						sourceFile,
						filePath,
						"attribute",
						{ attribute: name }
					)) {
						if (!isAllowed(found, allowlist)) violations.push(found);
					}
				}
			}
			// Keep walking: JSX can also live in an attribute (for example a
			// component's `vnode` prop), and its text and labels need the same check.
		}

		if (ts.isJsxExpression(node) && node.expression && node.parent) {
			const parentIsElement = ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent);
			if (parentIsElement && !skippedByTag(node)) {
				for (const found of checkRenderedExpression(
					node.expression,
					sourceFile,
					filePath,
					"text"
				)) {
					if (!isAllowed(found, allowlist)) violations.push(found);
				}
			}
		}

		if (ts.isCallExpression(node)) {
			const callee = node.expression;
			let name = "";
			if (ts.isIdentifier(callee)) name = callee.text;
			else if (ts.isPropertyAccessExpression(callee)) name = callee.name.text;
			if (ERROR_SETTER.test(name) && node.arguments.length > 0) {
				for (const found of checkRenderedExpression(
					node.arguments[0],
					sourceFile,
					filePath,
					"error"
				)) {
					if (!isAllowed(found, allowlist)) violations.push(found);
				}
			}
		}

		ts.forEachChild(node, visit);
	}

	visit(sourceFile);
	return violations;
}

async function scanAstro(filePath, source, allowlist) {
	const parsed = await parseAstro(source, { position: true });
	if (parsed.errors?.length) {
		// The build itself reports syntax errors; don't turn this check into a parser.
		return [];
	}
	const violations = [];

	function attrValue(attributes, name) {
		const attr = (attributes ?? []).find((candidate) => candidate.name === name);
		return attr && typeof attr.value === "string" ? attr.value : "";
	}

	function allowedAttrs(attributes) {
		const spec = attrValue(attributes, "data-i18n-attr");
		return new Set(
			spec
				.split(";")
				.map((part) => part.split(":")[0]?.trim())
				.filter(Boolean)
		);
	}

	function lineOf(position) {
		return {
			line: (position?.start?.line ?? 1) - 1,
			character: (position?.start?.column ?? 1) - 1,
		};
	}

	/**
	 * Scans the JavaScript half of an Astro `{expression}`. The compiler's AST
	 * splits markup out of the expression, so nested elements are replaced by
	 * `null` here (they are scanned as markup below) and the remaining source is
	 * parsed as an expression. This is what catches literal strings inside
	 * conditionals such as `{busy ? "Saving" : "Save"}`.
	 */
	function expressionLiteralViolations(raw, position, kind, extra = {}) {
		if (!raw.trim()) return [];
		const sourceFile = ts.createSourceFile(
			"astro-expression.ts",
			`(${raw})`,
			ts.ScriptTarget.Latest,
			true,
			ts.ScriptKind.TS
		);
		const statement = sourceFile.statements[0];
		if (!statement || !ts.isExpressionStatement(statement)) return [];
		const at = lineOf(position);
		return checkRenderedExpression(statement.expression, sourceFile, filePath, kind, extra).map(
			(found) => ({ ...found, line: at.line + 1, column: at.character + 1 })
		);
	}

	async function visit(node, inheritedSkip = false) {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) {
			for (const child of node) await visit(child, inheritedSkip);
			return;
		}
		if (node.type === "frontmatter" || node.type === "attribute") return;

		if (node.type === "text") {
			const text = normalized(node.value);
			if (hasLetters(text) && !inheritedSkip) {
				const found = violation(
					filePath,
					null,
					lineOf(node.position),
					"text",
					text
				);
				if (!isAllowed(found, allowlist)) violations.push(found);
			}
			return;
		}

		if (node.type === "expression") {
			let raw = "";
			const nested = [];
			for (const child of node.children ?? []) {
				if (child.type === "text") {
					raw += child.value ?? "";
				} else {
					raw += "null";
					nested.push(child);
				}
			}
			if (!inheritedSkip) {
				for (const found of expressionLiteralViolations(raw, node.position, "text")) {
					if (!isAllowed(found, allowlist)) violations.push(found);
				}
			}
			for (const child of nested) await visit(child, inheritedSkip);
			return;
		}

		const tagName = node.type === "element" || node.type === "component" ? node.name : "";
		const skipSubtree = inheritedSkip || SKIP_ELEMENTS.has(tagName);
		const hasDataI18n = !!attrValue(node.attributes, "data-i18n");
		const attrAllow = allowedAttrs(node.attributes);

		for (const attribute of node.attributes ?? []) {
			if (!attribute.name || attribute.kind === "empty" || attribute.kind === "spread") continue;
			const isMetaContent =
				attribute.name === "content" &&
				tagName === "meta" &&
				metaContentIsUserFacing(
					attrValue(node.attributes, "name"),
					attrValue(node.attributes, "property")
				);
			const isLoadingText = attribute.name === "text" && tagName === "Loading";
			if (!USER_FACING_ATTRIBUTES.has(attribute.name) && !isLoadingText && !isMetaContent)
				continue;
			if (skipSubtree || attrAllow.has(attribute.name)) continue;
			const rawValue = typeof attribute.value === "string" ? attribute.value : "";
			let text = "";
			if (attribute.kind === "expression") {
				for (const found of expressionLiteralViolations(
					rawValue,
					attribute.position ?? node.position,
					"attribute",
					{ attribute: attribute.name }
				)) {
					if (!isAllowed(found, allowlist)) violations.push(found);
				}
				continue;
			} else {
				text = rawValue;
			}
			if (!hasLetters(text)) continue;
			const found = violation(
				filePath,
				null,
				lineOf(attribute.position ?? node.position),
				"attribute",
				text,
				{ attribute: attribute.name }
			);
			if (!isAllowed(found, allowlist)) violations.push(found);
		}

		if (node.children) {
			for (const child of node.children) {
				await visit(child, skipSubtree || (hasDataI18n && child.type === "text"));
			}
		}
	}

	await visit(parsed.ast);
	return violations;
}

/**
 * Scans one file's source. Exported for tests; the CLI below scans the workspace.
 * `filePath` is relative to apps/web (for example `src/islands/Foo.tsx`).
 */
export async function scanSource(filePath, source, allowlist = []) {
	if (filePath.endsWith(".tsx")) return scanTsx(filePath, source, allowlist);
	if (filePath.endsWith(".astro")) return scanAstro(filePath, source, allowlist);
	return [];
}

function walk(dir, out) {
	if (!existsSync(dir)) return;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walk(full, out);
		else if (
			!/\.test\./.test(entry.name) &&
			(entry.name.endsWith(".tsx") || entry.name.endsWith(".astro"))
		) {
			out.push(full);
		}
	}
}

export async function scanWorkspace(allowlist = []) {
	const files = [];
	walk(join(srcRoot, "pages"), files);
	walk(join(srcRoot, "layouts"), files);
	walk(join(srcRoot, "islands"), files);
	const violations = [];
	for (const file of files.sort()) {
		const rel = relative(webRoot, file).split(sep).join("/");
		violations.push(...(await scanSource(rel, readFileSync(file, "utf8"), allowlist)));
	}
	return violations;
}

function loadAllowlist() {
	if (!existsSync(allowlistPath)) return [];
	try {
		const parsed = JSON.parse(readFileSync(allowlistPath, "utf8"));
		return Array.isArray(parsed) ? parsed : [];
	} catch (error) {
		console.error(`check-i18n: could not read ${allowlistPath}: ${error.message}`);
		process.exit(1);
	}
}

function describe(v) {
	const target = v.attribute ? `${v.attribute}="${v.text}"` : `"${v.text}"`;
	const kind =
		v.kind === "attribute" ? "untranslated attribute" : v.kind === "error" ? "untranslated error message" : "untranslated text";
	const suggestion = v.attribute
		? `${v.attribute}={t("${v.suggestedKey}")}`
		: `t("${v.suggestedKey}")`;
	const area = areaForFile(v.file);
	return (
		`${v.file}:${v.line}:${v.column}  ${kind} ${target}\n` +
		`  Move it into the catalog and use ${suggestion}; add the key to ` +
		`src/i18n/messages/en/${area}.ts and src/i18n/messages/tr/${area}.ts.`
	);
}

async function main() {
	const allowlist = loadAllowlist();
	const violations = await scanWorkspace(allowlist);
	if (violations.length === 0) {
		console.log("check-i18n: OK — no untranslated interface text found.");
		return;
	}
	for (const v of violations) console.error(`check-i18n: ${describe(v)}`);
	console.error(
		`check-i18n: ${violations.length} untranslated interface string(s). ` +
			"See apps/docs/src/content/docs/contributing/i18n.md for the rules and the allowlist."
	);
	process.exit(1);
}

const invokedDirectly =
	process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
	await main();
}
