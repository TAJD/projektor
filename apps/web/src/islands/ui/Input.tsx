import type { JSX, Ref } from "preact";

const BASE_CLASS = "field px-[0.625rem] py-[0.4rem] font-[inherit]";

// A caller's own width (w-28, flex-1) must not fight w-full in the stylesheet.
const classesFor = (extra?: string) =>
	[
		BASE_CLASS,
		!/(^|\s)(w-|flex-1)/.test(extra ?? "") && "w-full",
		!/(^|\s)text-(xs|ui|sm|base|lg|xl|2xl)/.test(extra ?? "") && "text-sm",
		extra,
	]
		.filter(Boolean)
		.join(" ");

export interface InputProps extends Omit<JSX.InputHTMLAttributes<HTMLInputElement>, "ref"> {
	class?: string;
	inputRef?: Ref<HTMLInputElement>;
}

export interface TextareaProps
	extends Omit<JSX.TextareaHTMLAttributes<HTMLTextAreaElement>, "ref"> {
	class?: string;
	inputRef?: Ref<HTMLTextAreaElement>;
}

export function Input({ class: extraClass, inputRef, ...rest }: InputProps) {
	const classes = classesFor(extraClass);
	return <input ref={inputRef} class={classes} {...rest} />;
}

export function Textarea({ class: extraClass, inputRef, ...rest }: TextareaProps) {
	const classes = classesFor(extraClass);
	return <textarea ref={inputRef} class={classes} {...rest} />;
}
