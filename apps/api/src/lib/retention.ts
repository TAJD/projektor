export const DEFAULT_ACTIVITY_RETENTION_DAYS = 365;

export function parseRetentionDays(raw: string | undefined, defaultDays: number): number {
	const days = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
	return Number.isFinite(days) && days > 0 ? days : defaultDays;
}
