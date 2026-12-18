import { formatDateTime } from "../lib/date";
import { Badge } from "./ui/Badge";

export const STATUS_LABELS: Record<string, string> = {
	new: "New",
	reviewed: "Reviewed",
	actioned: "Actioned",
};

export function ratingDisplay(rating: number | null, scale: string | null): string {
	if (rating === null) return "—";
	if (scale === "thumbs") return rating > 0 ? "👍" : "👎";
	const stars = Math.max(0, Math.min(5, rating));
	return "★".repeat(stars) + "☆".repeat(5 - stars);
}

export function ratingLabel(rating: number | null, scale: string | null): string {
	if (rating === null) return "No rating";
	if (scale === "thumbs") return rating > 0 ? "Thumbs up" : "Thumbs down";
	return `${rating} out of 5 stars`;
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
