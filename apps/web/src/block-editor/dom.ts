import { effect } from "@preact/signals";
import { locale } from "../i18n/runtime";

export function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = "",
	attributes: Record<string, string> = {}
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	node.className = className;
	for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
	return node;
}

export function button(className: string, onPress: (event: MouseEvent) => void): HTMLButtonElement {
	const node = el("button", className, { type: "button" });
	// Keeps the caret, and the phone keyboard, where they are.
	node.addEventListener("mousedown", (event) => event.preventDefault());
	node.addEventListener("click", onPress);
	return node;
}

/** Copy that is rewritten in place when the interface language changes. */
export function createCopy() {
	const writers = new Set<() => void>();
	const stop = effect(() => {
		locale.value;
		for (const write of writers) write();
	});
	return {
		bind(write: () => void) {
			writers.add(write);
			write();
			return () => writers.delete(write);
		},
		destroy() {
			stop();
			writers.clear();
		},
	};
}

export type Copy = ReturnType<typeof createCopy>;
