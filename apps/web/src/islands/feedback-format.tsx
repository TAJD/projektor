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
	return new Date(ts * 1000).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	});
}

export function StatusPill({ status }: Readonly<{ status: string }>) {
	const tone =
		status === "new" ? "border-accent text-accent font-semibold" : "border-border text-text-muted";
	return (
		<span class={`inline-block text-[0.7rem] px-1.5 py-0.5 rounded border bg-bg ${tone}`}>
			{STATUS_LABELS[status] ?? status}
		</span>
	);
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
