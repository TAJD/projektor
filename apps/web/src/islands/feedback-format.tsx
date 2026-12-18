import { t } from "../i18n";
import { formatDateTime } from "../lib/date";
import { Badge } from "./ui/Badge";

export const STATUS_LABELS: Record<string, string> = {
	get new() {
		return t("feedback.itemStatus.new");
	},
	get reviewed() {
		return t("feedback.itemStatus.reviewed");
	},
	get actioned() {
		return t("feedback.itemStatus.actioned");
	},
	get resolved() {
		return t("feedback.itemStatus.resolved");
	},
	get declined() {
		return t("feedback.itemStatus.declined");
	},
};

export function ratingDisplay(rating: number | null, scale: string | null): string {
	if (rating === null) return "—";
	if (scale === "thumbs") return rating > 0 ? "👍" : "👎";
	const stars = Math.max(0, Math.min(5, rating));
	return "★".repeat(stars) + "☆".repeat(5 - stars);
}

export function ratingLabel(rating: number | null, scale: string | null): string {
	if (rating === null) return t("feedback.rating.none");
	if (scale === "thumbs") {
		return rating > 0 ? t("feedback.rating.thumbsUp") : t("feedback.rating.thumbsDown");
	}
	return t("feedback.rating.outOfFive", { rating });
}

export function formatDate(ts: number): string {
	return formatDateTime(ts, { dateStyle: "medium", timeStyle: "short" });
}

export function StatusPill({ status }: Readonly<{ status: string }>) {
	const tone =
		status === "new" ? "border-accent text-accent font-semibold" : "border-border text-text-muted";
	return <Badge class={`border bg-bg ${tone}`}>{STATUS_LABELS[status] ?? status}</Badge>;
}

export function Rating({
	rating,
	scale,
}: Readonly<{ rating: number | null; scale: string | null }>) {
	return (
		<span role="img" aria-label={ratingLabel(rating, scale)}>
			{ratingDisplay(rating, scale)}
		</span>
	);
}
