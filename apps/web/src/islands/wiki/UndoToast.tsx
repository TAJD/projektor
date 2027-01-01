import { useEffect, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../../i18n";
import { Button } from "../ui/Button";
import { XMarkIcon } from "../ui/icons";
import type { UndoToast } from "./types";

// PROJ-807: shown after deleting a page. No existing toast utility in apps/web/src —
// this is deliberately minimal (a fixed-position bar, not a general-purpose stack)
// rather than introducing a new shared abstraction for a single call site.
const UNDO_TOAST_TIMEOUT_MS = 8000;

// Each toast gets its own UndoToastBar instance (keyed per toast object), so undo/hover/
// focus state always starts fresh — no reset effect that could race a hover or focus
// arriving before it runs.
const undoToastKeys = new WeakMap<UndoToast, number>();

let nextUndoToastKey = 0;

export function UndoToastView({
	toast,
	onDismiss,
}: {
	toast: UndoToast | null;
	onDismiss: () => void;
}) {
	if (!toast) return null;
	let key = undoToastKeys.get(toast);
	if (key === undefined) {
		key = ++nextUndoToastKey;
		undoToastKeys.set(toast, key);
	}
	return <UndoToastBar key={key} toast={toast} onDismiss={onDismiss} />;
}

function UndoToastBar({ toast, onDismiss }: { toast: UndoToast; onDismiss: () => void }) {
	const [undoing, setUndoing] = useState(false);
	const [undoError, setUndoError] = useState<UiError | null>(null);
	const [hovered, setHovered] = useState(false);
	const [focusWithin, setFocusWithin] = useState(false);
	// Don't pull the toast out from under someone who is reading it, reaching for Undo
	// with a keyboard, or waiting on an Undo already in progress. Any of those resets the
	// countdown; it restarts in full once they're all false again.
	const paused = undoing || hovered || focusWithin;

	useEffect(() => {
		if (paused) return;
		const timer = setTimeout(onDismiss, UNDO_TOAST_TIMEOUT_MS);
		return () => clearTimeout(timer);
	}, [paused, onDismiss]);

	const current = toast;

	async function handleUndo() {
		if (!current.undo) return;
		setUndoing(true);
		setUndoError(null);
		let result: string;
		try {
			result = await current.undo();
		} catch (e) {
			setUndoError(messageRef("wiki.undoFailed", { error: String(e) }));
			setUndoing(false);
			return;
		}
		onDismiss();
		try {
			await current.afterUndo?.(result);
		} catch {
			// The undo itself succeeded — a failed refresh afterwards isn't an undo failure.
		}
	}

	return (
		<div
			role="status"
			class={[
				"fixed bottom-4 left-1/2 -translate-x-1/2 z-[200] flex items-center gap-3",
				"bg-surface border border-border rounded-sm shadow-elevation-lg px-4 py-3 text-sm text-text-base",
			].join(" ")}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			onFocusIn={() => setFocusWithin(true)}
			onFocusOut={(e) => {
				const next = e.relatedTarget;
				if (!(next instanceof Node) || !e.currentTarget.contains(next)) setFocusWithin(false);
			}}
		>
			<span>{renderUiError(undoError) ?? current.message}</span>
			{current.undo && !undoError && (
				<Button variant="outline" size="sm" onClick={handleUndo} disabled={undoing}>
					{undoing ? t("wiki.undoing") : t("wiki.undo")}
				</Button>
			)}
			<button
				type="button"
				aria-label={t("common.dismiss")}
				class="bg-transparent border-none cursor-pointer text-text-muted"
				onClick={onDismiss}
			>
				<XMarkIcon className="h-4 w-4" aria-hidden="true" />
			</button>
		</div>
	);
}
