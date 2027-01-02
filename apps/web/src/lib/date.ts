// Every displayed timestamp goes through these. All take unix seconds.
//
// The default locale is the active interface locale, so callers never need to
// know what language the user chose. Pass an explicit locale only for tests or
// for a value that is deliberately fixed to a locale.
import { formattingLocale, t } from "../i18n";

/**
 * Timestamps keep the browser's regional variant when its language matches the
 * selected interface language (for example en-GB while English is selected),
 * and otherwise use the selected language. Day-only dates keep using the
 * selected language directly.
 */
function timestampLocale(): string {
	const selected = formattingLocale();
	if (typeof navigator === "undefined") return selected;
	const browser = navigator.language;
	if (!browser) return selected;
	const languageOf = (tag: string) => tag.split("-")[0]?.toLowerCase() ?? "";
	return languageOf(browser) === languageOf(selected) ? browser : selected;
}

// Building a formatter is slow, and a page can show dozens of dates.
const formatters = new Map<string, Intl.DateTimeFormat>();

function format(date: Date, locale: string, options?: Intl.DateTimeFormatOptions): string {
	// A formatter throws on these, where toLocaleString returned this text.
	if (Number.isNaN(date.getTime())) return "Invalid Date";
	const key = `${locale}|${options ? JSON.stringify(options) : ""}`;
	let formatter = formatters.get(key);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(locale, options);
		formatters.set(key, formatter);
	}
	return formatter.format(date);
}

const DATE_AND_TIME: Intl.DateTimeFormatOptions = {
	year: "numeric",
	month: "numeric",
	day: "numeric",
	hour: "numeric",
	minute: "numeric",
	second: "numeric",
};

export function formatDate(
	ts: number,
	localeOrOptions?: string | Intl.DateTimeFormatOptions,
	options?: Intl.DateTimeFormatOptions
): string {
	const locale = typeof localeOrOptions === "string" ? localeOrOptions : timestampLocale();
	const formatOptions = typeof localeOrOptions === "string" ? options : localeOrOptions;
	return format(new Date(ts * 1000), locale, formatOptions);
}

export function formatDateTime(
	ts: number,
	options: Intl.DateTimeFormatOptions = DATE_AND_TIME,
	locale?: string
): string {
	return format(new Date(ts * 1000), locale ?? timestampLocale(), options);
}

export function formatRelative(unixSeconds: number): string {
	const diff = Date.now() / 1000 - unixSeconds;
	if (diff < 60) return t("shared.time.justNow");
	if (diff < 3600) return t("shared.time.minutesAgo", { count: Math.floor(diff / 60) });
	if (diff < 86400) return t("shared.time.hoursAgo", { count: Math.floor(diff / 3600) });
	if (diff < 7 * 86400) return t("shared.time.daysAgo", { count: Math.floor(diff / 86400) });
	return formatDate(unixSeconds);
}

/** For "YYYY-MM-DD" days, which carry no time zone. */
export function formatShortDate(iso: string): string {
	const d = new Date(`${iso}T00:00:00Z`);
	if (Number.isNaN(d.getTime())) return iso;
	return format(d, formattingLocale(), {
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	});
}

export function formatFullDate(iso: string): string {
	const d = new Date(`${iso}T00:00:00Z`);
	if (Number.isNaN(d.getTime())) return iso;
	return format(d, formattingLocale(), {
		month: "short",
		day: "numeric",
		year: "numeric",
		timeZone: "UTC",
	});
}
