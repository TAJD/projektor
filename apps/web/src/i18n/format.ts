import type { MessageParams } from "./types";

/**
 * A deliberately small ICU MessageFormat subset:
 *
 *   {name}                                  simple substitution
 *   {name, number}                          Intl.NumberFormat
 *   {name, number, integer|percent|compact} number with a named style
 *   {name, plural, offset:1 =0 {...} one {...} other {...}}
 *
 * `#` inside a plural branch is the locale-formatted number (minus offset).
 * `{{` and `}}` render literal braces. Text outside placeholders is literal.
 *
 * The syntax is intentionally narrower than full ICU: dates are formatted by
 * the helpers in `lib/date.ts` and passed in as strings. Any malformed
 * message throws, so the caller can fall back to the English message.
 */
export class MessageFormatError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MessageFormatError";
	}
}

const numberFormats = new Map<string, Intl.NumberFormat>();
const pluralRules = new Map<string, Intl.PluralRules>();
const pluralCategoryCache = new Map<string, readonly string[]>();

function numberFormatter(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
	const key = `${locale}|${options ? JSON.stringify(options) : ""}`;
	let formatter = numberFormats.get(key);
	if (!formatter) {
		formatter = new Intl.NumberFormat(locale, options);
		numberFormats.set(key, formatter);
	}
	return formatter;
}

function pluralRule(locale: string): Intl.PluralRules {
	let rules = pluralRules.get(locale);
	if (!rules) {
		rules = new Intl.PluralRules(locale);
		pluralRules.set(locale, rules);
	}
	return rules;
}

function requiredPluralCategories(locale: string): readonly string[] {
	let categories = pluralCategoryCache.get(locale);
	if (!categories) {
		categories = pluralRule(locale).resolvedOptions().pluralCategories;
		pluralCategoryCache.set(locale, categories);
	}
	return categories;
}

function findClosingBrace(input: string, openIndex: number): number {
	let depth = 0;
	for (let i = openIndex; i < input.length; i++) {
		if (input[i] === "{") depth++;
		else if (input[i] === "}") {
			depth--;
			if (depth === 0) return i;
		}
	}
	return -1;
}

function findTopLevelComma(input: string, from: number): number {
	let depth = 0;
	for (let i = from; i < input.length; i++) {
		const c = input[i];
		if (c === "{") depth++;
		else if (c === "}") depth--;
		else if (c === "," && depth === 0) return i;
	}
	return -1;
}

const NUMBER_STYLES: Record<string, Intl.NumberFormatOptions> = {
	"": {},
	integer: { maximumFractionDigits: 0 },
	percent: { style: "percent" },
	compact: { notation: "compact" },
};

const PLURAL_CATEGORIES = new Set(["zero", "one", "two", "few", "many", "other"]);

interface PluralBranch {
	selector: string;
	content: string;
}

function parsePluralBody(body: string): { offset: number; branches: PluralBranch[] } {
	let offset = 0;
	const branches: PluralBranch[] = [];
	let index = 0;
	while (index < body.length) {
		while (index < body.length && /\s/.test(body[index])) index++;
		if (index >= body.length) break;
		const offsetMatch = /^offset:\s*(\d+)/.exec(body.slice(index));
		if (offsetMatch) {
			offset = Number(offsetMatch[1]);
			index += offsetMatch[0].length;
			continue;
		}
		const start = index;
		while (index < body.length && !/\s/.test(body[index]) && body[index] !== "{") index++;
		const selector = body.slice(start, index);
		while (index < body.length && /\s/.test(body[index])) index++;
		if (!selector || body[index] !== "{") {
			throw new MessageFormatError(`Invalid plural branch in "${body}"`);
		}
		const close = findClosingBrace(body, index);
		if (close === -1) throw new MessageFormatError(`Unclosed plural branch in "${body}"`);
		branches.push({ selector, content: body.slice(index + 1, close) });
		index = close + 1;
	}
	if (branches.length === 0) throw new MessageFormatError(`Plural has no branches: "${body}"`);
	return { offset, branches };
}

function pluralCategory(selector: string): boolean {
	if (selector.startsWith("=")) {
		return /^=-?\d+(?:\.\d+)?$/.test(selector);
	}
	return PLURAL_CATEGORIES.has(selector);
}

function assertPluralCategories(name: string, branches: PluralBranch[], locale: string): void {
	const missing = requiredPluralCategories(locale).filter(
		(category) => !branches.some((branch) => branch.selector === category)
	);
	if (missing.length > 0) {
		throw new MessageFormatError(
			`Plural "${name}" for locale ${locale} is missing: ${missing.join(", ")}`
		);
	}
}

function formatPlural(
	name: string,
	value: MessageParams[string],
	body: string,
	params: MessageParams,
	templateLocale: string,
	numberLocale: string
): string {
	if (value === undefined || value === null || value === "") return "";
	const numeric = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(numeric)) return "";
	const { offset, branches } = parsePluralBody(body);
	const adjusted = numeric - offset;
	for (const branch of branches) {
		if (!pluralCategory(branch.selector)) {
			throw new MessageFormatError(`Unknown plural selector "${branch.selector}"`);
		}
	}
	if (!branches.some((b) => b.selector === "other")) {
		throw new MessageFormatError(
			`Message for ${name} has no "other" plural branch (locale ${templateLocale})`
		);
	}
	assertPluralCategories(name, branches, templateLocale);
	// ICU's offset subtracts from the value for plural-rule selection and for `#`,
	// but explicit `=N` selectors match the original input value.
	const exact = branches.find((b) => b.selector === `=${numeric}`);
	const category = pluralRule(templateLocale).select(adjusted);
	const chosen =
		exact ??
		branches.find((b) => b.selector === category) ??
		branches.find((b) => b.selector === "other");
	if (!chosen) {
		throw new MessageFormatError(
			`Message for ${name} has no "other" plural branch (locale ${templateLocale})`
		);
	}
	const count = numberFormatter(numberLocale).format(adjusted);
	return formatTemplate(chosen.content.replace(/#/g, count), params, templateLocale, numberLocale);
}

function formatPlaceholder(
	expr: string,
	params: MessageParams,
	templateLocale: string,
	numberLocale: string
): string {
	const firstComma = findTopLevelComma(expr, 0);
	const name = (firstComma === -1 ? expr : expr.slice(0, firstComma)).trim();
	if (!name) throw new MessageFormatError(`Empty placeholder in "${expr}"`);
	if (firstComma === -1) {
		const value = params[name];
		return value === undefined || value === null ? "" : String(value);
	}
	const secondComma = findTopLevelComma(expr, firstComma + 1);
	const type = (
		secondComma === -1 ? expr.slice(firstComma + 1) : expr.slice(firstComma + 1, secondComma)
	).trim();
	const rest = secondComma === -1 ? "" : expr.slice(secondComma + 1).trim();
	if (type === "plural") {
		if (secondComma === -1 || !rest) {
			throw new MessageFormatError(`Missing plural body for "${name}"`);
		}
		return formatPlural(name, params[name], rest, params, templateLocale, numberLocale);
	}
	if (type === "number") {
		const value = params[name];
		if (value === undefined || value === null || value === "") return "";
		const numeric = typeof value === "number" ? value : Number(value);
		if (!Number.isFinite(numeric)) return "";
		const style = NUMBER_STYLES[rest];
		if (!style) throw new MessageFormatError(`Unknown number style "${rest}"`);
		return numberFormatter(numberLocale, style).format(numeric);
	}
	throw new MessageFormatError(`Unknown placeholder type "${type}" for "${name}"`);
}

/**
 * Formats one message. Throws on malformed syntax; callers fall back to English.
 * `templateLocale` chooses the plural branch; `numberLocale` (defaulting to the
 * same language) formats numbers and `#`. An English fallback can therefore keep
 * English plural rules while formatting numbers for the reader's language.
 */
export function formatMessage(
	template: string,
	params: MessageParams,
	templateLocale: string,
	numberLocale = templateLocale
): string {
	return formatTemplate(template, params, templateLocale, numberLocale);
}

function formatTemplate(
	template: string,
	params: MessageParams,
	templateLocale: string,
	numberLocale: string
): string {
	let out = "";
	let index = 0;
	while (index < template.length) {
		const char = template[index];
		if (char === "{") {
			if (template[index + 1] === "{") {
				out += "{";
				index += 2;
				continue;
			}
			const close = findClosingBrace(template, index);
			if (close === -1) throw new MessageFormatError(`Unclosed placeholder in "${template}"`);
			out += formatPlaceholder(
				template.slice(index + 1, close),
				params,
				templateLocale,
				numberLocale
			);
			index = close + 1;
		} else if (char === "}") {
			if (template[index + 1] === "}") {
				out += "}";
				index += 2;
				continue;
			}
			throw new MessageFormatError(`Unexpected "}" in "${template}"`);
		} else {
			out += char;
			index++;
		}
	}
	return out;
}

/**
 * Returns every parameter a template reads. Throws on malformed syntax, so it
 * doubles as a catalog validator. Tests use it to compare en/tr placeholder
 * sets and to check that call sites pass the right names. Passing a locale also
 * requires each plural to cover every category that locale needs.
 */
export function messageParameterNames(template: string, locale?: string): string[] {
	const names = new Set<string>();
	collectParameterNames(template, names, locale);
	return [...names].sort();
}

function collectParameterNames(template: string, names: Set<string>, locale?: string): void {
	let index = 0;
	while (index < template.length) {
		const char = template[index];
		if (char === "{") {
			if (template[index + 1] === "{") {
				index += 2;
				continue;
			}
			const close = findClosingBrace(template, index);
			if (close === -1) throw new MessageFormatError(`Unclosed placeholder in "${template}"`);
			const expr = template.slice(index + 1, close);
			const firstComma = findTopLevelComma(expr, 0);
			const name = (firstComma === -1 ? expr : expr.slice(0, firstComma)).trim();
			if (!name) throw new MessageFormatError(`Empty placeholder in "${expr}"`);
			names.add(name);
			if (firstComma !== -1) {
				const secondComma = findTopLevelComma(expr, firstComma + 1);
				const type = (
					secondComma === -1 ? expr.slice(firstComma + 1) : expr.slice(firstComma + 1, secondComma)
				).trim();
				const rest = secondComma === -1 ? "" : expr.slice(secondComma + 1).trim();
				if (type === "plural") {
					if (secondComma === -1 || !rest) {
						throw new MessageFormatError(`Missing plural body for "${name}"`);
					}
					const { branches } = parsePluralBody(rest);
					if (!branches.some((b) => b.selector === "other")) {
						throw new MessageFormatError(`Plural "${name}" has no "other" branch`);
					}
					for (const branch of branches) {
						if (!pluralCategory(branch.selector)) {
							throw new MessageFormatError(`Unknown plural selector "${branch.selector}"`);
						}
						collectParameterNames(branch.content, names, locale);
					}
					if (locale) assertPluralCategories(name, branches, locale);
				} else if (type === "number") {
					if (!(rest in NUMBER_STYLES)) {
						throw new MessageFormatError(`Unknown number style "${rest}"`);
					}
				} else {
					throw new MessageFormatError(`Unknown placeholder type "${type}"`);
				}
			}
			index = close + 1;
		} else if (char === "}") {
			if (template[index + 1] === "}") {
				index += 2;
				continue;
			}
			throw new MessageFormatError(`Unexpected "}" in "${template}"`);
		} else {
			index++;
		}
	}
}

/** Formats a number for the active locale. Exported through the i18n runtime. */
export function formatNumberValue(
	value: number,
	locale: string,
	options?: Intl.NumberFormatOptions
): string {
	return numberFormatter(locale, options).format(value);
}
