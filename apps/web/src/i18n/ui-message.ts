import type { MessageKey } from "./messages/en";
import { t } from "./runtime";
import type { MessageParams } from "./types";

/** A message held in component state and rendered later, in the current language. */
export type MessageRef = { key: MessageKey; params?: MessageParams };

/** App-generated errors can be translated messages; server errors stay plain text. */
export type UiError = MessageRef | string;

export function messageRef(key: MessageKey, params?: MessageParams): MessageRef {
	return { key, params };
}

/** Call during render so reading `t()` subscribes the component to language changes. */
export function renderUiError(error: UiError | null | undefined): string | null {
	if (error === null || error === undefined) return null;
	return typeof error === "string" ? error : t(error.key, error.params);
}
