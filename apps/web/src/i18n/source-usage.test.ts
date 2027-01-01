import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { en as editorEn } from "../block-editor/messages";
import { messageParameterNames } from "./format";
import { en } from "./messages/en";

const SRC = join(__dirname, "..");

function walk(dir: string, out: string[]): void {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "i18n" || entry.name === "test") continue;
			walk(full, out);
		} else if (/\.(ts|tsx|astro)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
			out.push(full);
		}
	}
}

// The block editor's messages travel with it, outside the global catalogs.
const catalogFor = (file: string): Record<string, string> =>
	file.startsWith("block-editor/") ? editorEn : en;

function checkKey(errors: string[], file: string, key: string): boolean {
	if (Object.hasOwn(catalogFor(file), key)) return true;
	errors.push(`${file}: unknown message key "${key}"`);
	return false;
}

function parseAttrSpec(spec: string): string[] {
	return spec
		.split(";")
		.map((part) => part.split(":")[1]?.trim())
		.filter((key): key is string => !!key);
}

function scanTs(file: string, source: string, errors: string[]): void {
	const sourceFile = ts.createSourceFile(
		file,
		source,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TSX
	);
	const line = (node: ts.Node) =>
		sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;

	function visit(node: ts.Node): void {
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
			const name = node.expression.text;
			if ((name === "t" || name === "setDocumentTitle") && node.arguments.length > 0) {
				const first = node.arguments[0];
				if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) {
					const key = first.text;
					if (checkKey(errors, `${file}:${line(node)}`, key)) {
						const placeholders = messageParameterNames(catalogFor(file)[key]);
						if (placeholders.length > 0) {
							const params = node.arguments[1];
							if (!params) {
								errors.push(
									`${file}:${line(node)}: t("${key}") needs { ${placeholders.join(", ")} }`
								);
							} else if (ts.isObjectLiteralExpression(params)) {
								const hasSpread = params.properties.some(ts.isSpreadAssignment);
								if (!hasSpread) {
									const names = new Set(
										params.properties
											.map((property) =>
												ts.isPropertyAssignment(property) ||
												ts.isShorthandPropertyAssignment(property)
													? property.name.getText(sourceFile)
													: ""
											)
											.filter(Boolean)
									);
									for (const placeholder of placeholders) {
										if (!names.has(placeholder)) {
											errors.push(
												`${file}:${line(node)}: t("${key}") is missing parameter "${placeholder}"`
											);
										}
									}
								}
							}
						}
					}
				} else if (ts.isTemplateExpression(first)) {
					errors.push(
						`${file}:${line(node)}: t() needs a static message key, not a template literal`
					);
				}
			}
		}

		if (ts.isJsxAttribute(node)) {
			const name = node.name.getText(sourceFile);
			if (node.initializer && ts.isStringLiteral(node.initializer)) {
				const value = node.initializer.text;
				if (
					name === "titleKey" ||
					name === "descriptionKey" ||
					name === "pageLabelKey" ||
					name === "data-i18n"
				) {
					checkKey(errors, `${file}:${line(node)}`, value);
				} else if (name === "data-i18n-attr") {
					for (const key of parseAttrSpec(value)) checkKey(errors, `${file}:${line(node)}`, key);
				}
			}
		}

		ts.forEachChild(node, visit);
	}

	visit(sourceFile);
}

function scanAstro(file: string, source: string, errors: string[]): void {
	const lineAt = (index: number) => source.slice(0, index).split("\n").length;

	for (const match of source.matchAll(/\bt\(\s*["']([^"']+)["']/g)) {
		checkKey(errors, `${file}:${lineAt(match.index ?? 0)}`, match[1]);
	}
	for (const match of source.matchAll(
		/(?:titleKey|descriptionKey|pageLabelKey|data-i18n)=["']([^"']+)["']/g
	)) {
		checkKey(errors, `${file}:${lineAt(match.index ?? 0)}`, match[1]);
	}
	for (const match of source.matchAll(/data-i18n-attr=["']([^"']+)["']/g)) {
		for (const key of parseAttrSpec(match[1])) {
			checkKey(errors, `${file}:${lineAt(match.index ?? 0)}`, key);
		}
	}
}

const files: string[] = [];
walk(SRC, files);
const sources = files.map((file) => file.slice(SRC.length + 1).replaceAll("\\", "/")).sort();

describe("message key usage in source", () => {
	it("finds the source files", () => {
		expect(sources).toContain("layouts/Base.astro");
	});

	// One test per file, so no test grows with the tree (PROJ-1283).
	it.each(sources)("%s only uses known keys and passes the declared parameters", (rel) => {
		const errors: string[] = [];
		const source = readFileSync(join(SRC, rel), "utf8");
		if (rel.endsWith(".astro")) scanAstro(rel, source, errors);
		else scanTs(rel, source, errors);
		expect(errors).toEqual([]);
	});
});
