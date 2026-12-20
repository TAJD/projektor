import type { ComponentChildren } from "preact";

/** The one error message style. `class` is for spacing and placement only. */
export function FormError({
	class: extraClass,
	children,
}: Readonly<{ class?: string; children: ComponentChildren }>) {
	const classes = ["text-ui text-danger-text", extraClass].filter(Boolean).join(" ");
	return (
		<p role="alert" class={classes}>
			{children}
		</p>
	);
}
