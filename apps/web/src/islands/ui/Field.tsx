import type { ComponentChildren } from "preact";
import { FormError } from "./FormError";

export interface FieldProps {
	label: string;
	/** Omit for a control that names itself (Select, MultiSelect): the label is then a caption. */
	htmlFor?: string;
	required?: boolean;
	help?: string;
	error?: string;
	class?: string;
	/** No bottom margin, for rows that space themselves. */
	flush?: boolean;
	children: ComponentChildren;
}

export function Field({
	label,
	htmlFor,
	required,
	help,
	error,
	class: extraClass,
	flush,
	children,
}: FieldProps) {
	const Label = htmlFor ? "label" : "span";
	const classes = [!flush && "mb-3", extraClass].filter(Boolean).join(" ");

	return (
		<div class={classes}>
			<Label htmlFor={htmlFor} class="block mb-1 text-xs font-semibold text-text-muted">
				{label}
				{required && (
					<span aria-hidden="true" class="text-accent">
						{" "}
						*
					</span>
				)}
			</Label>
			{children}
			{error ? (
				<FormError class="mt-1">{error}</FormError>
			) : (
				help && <p class="mt-1 text-xs text-text-muted">{help}</p>
			)}
		</div>
	);
}
