export function Loading({
	text = "Loading…",
	class: extraClass = "text-sm text-text-muted",
}: Readonly<{ text?: string; class?: string }>) {
	return (
		<p role="status" class={extraClass}>
			{text}
		</p>
	);
}
