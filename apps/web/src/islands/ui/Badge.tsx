import type { ComponentChildren, JSX } from "preact";

export interface BadgeProps extends Omit<JSX.HTMLAttributes<HTMLSpanElement>, "class" | "style"> {
	class?: string;
	style?: JSX.CSSProperties;
	children: ComponentChildren;
}

/** Wraps Base.astro's `.badge` primitive. Color is always caller-supplied
 * via `style` (priority/status colors are computed per-issue, not static
 * variants) — matches every existing `.badge` call site. */
export function Badge({ class: extraClass, style, children, ...rest }: BadgeProps) {
	const classes = extraClass ? `badge ${extraClass}` : "badge";
	return (
		<span class={classes} style={style} {...rest}>
			{children}
		</span>
	);
}
