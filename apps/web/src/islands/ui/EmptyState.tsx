import type { ComponentChildren } from "preact";

export interface EmptyStateProps {
	title: string;
	description?: string;
	action?: ComponentChildren;
	icon?: ComponentChildren;
	class?: string;
	/** For a list inside a card or section, where the full-page padding is too much. */
	compact?: boolean;
}

export function EmptyState({
	title,
	description,
	action,
	icon,
	class: extraClass,
	compact,
}: EmptyStateProps) {
	const classes = [
		"flex flex-col items-center justify-center gap-2 text-center",
		compact ? "py-2" : "py-12 px-4",
		extraClass,
	]
		.filter(Boolean)
		.join(" ");

	return (
		<div class={classes}>
			{icon}
			<p class="text-sm font-medium text-text-base">{title}</p>
			{description && <p class="text-xs text-text-muted max-w-[28rem]">{description}</p>}
			{action && <div class="mt-2">{action}</div>}
		</div>
	);
}
