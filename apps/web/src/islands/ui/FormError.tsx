import type { ComponentChildren, JSX } from "preact";

export interface FormErrorProps extends Omit<JSX.HTMLAttributes<HTMLElement>, "class" | "as"> {
	/** Spacing and placement only. */
	class?: string;
	as?: "p" | "span" | "div";
	children: ComponentChildren;
}

/** The one error message style. */
export function FormError({ class: extraClass, as: Tag = "p", children, ...rest }: FormErrorProps) {
	const classes = ["text-ui text-danger-text", extraClass].filter(Boolean).join(" ");
	return (
		<Tag {...(rest as Record<string, unknown>)} role="alert" class={classes}>
			{children}
		</Tag>
	);
}
