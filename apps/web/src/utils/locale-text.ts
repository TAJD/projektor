import { formattingLocale } from "../i18n";

/**
 * Locale-aware casing for text shown to people (initials, filter markers,
 * accessible names). Never use these for identifiers or API values: project
 * keys, issue refs and stored field identifiers keep their canonical casing.
 */
export function localeUpper(text: string): string {
	return text.toLocaleUpperCase(formattingLocale());
}

export function localeLower(text: string): string {
	return text.toLocaleLowerCase(formattingLocale());
}

export function compareLocale(a: string, b: string): number {
	return a.localeCompare(b, formattingLocale());
}
