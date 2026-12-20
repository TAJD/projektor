// Every displayed timestamp goes through these. All take unix seconds.

export function formatDate(ts: number, locale?: string, options?: Intl.DateTimeFormatOptions) {
	return new Date(ts * 1000).toLocaleDateString(locale, options);
}

export function formatDateTime(ts: number, options?: Intl.DateTimeFormatOptions) {
	return new Date(ts * 1000).toLocaleString(undefined, options);
}

export function formatRelative(unixSeconds: number): string {
	const diff = Date.now() / 1000 - unixSeconds;
	if (diff < 60) return "just now";
	if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
	if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
	if (diff < 7 * 86400) return `${Math.floor(diff / 86400)}d ago`;
	return formatDate(unixSeconds);
}

/** For "YYYY-MM-DD" days, which carry no time zone. */
export function formatShortDate(iso: string): string {
	const d = new Date(`${iso}T00:00:00Z`);
	if (Number.isNaN(d.getTime())) return iso;
	return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function formatFullDate(iso: string): string {
	const d = new Date(`${iso}T00:00:00Z`);
	if (Number.isNaN(d.getTime())) return iso;
	return d.toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
		timeZone: "UTC",
	});
}
