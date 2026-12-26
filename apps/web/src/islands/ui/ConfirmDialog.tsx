import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { t } from "../../i18n";
import { Button } from "./Button";
import { ButtonRow } from "./ButtonRow";
import { Dialog } from "./Dialog";

export function ConfirmDialog({
	open,
	title,
	confirmLabel,
	cancelLabel = t("common.cancel"),
	busy,
	confirmDisabled,
	tone = "danger",
	onConfirm,
	onCancel,
	children,
}: Readonly<{
	open: boolean;
	title: string;
	confirmLabel: string;
	cancelLabel?: string;
	busy?: boolean;
	confirmDisabled?: boolean;
	/** "primary" for actions that destroy nothing. */
	tone?: "danger" | "primary";
	onConfirm: () => void;
	onCancel: () => void;
	children?: ComponentChildren;
}>) {
	const bodyRef = useRef<HTMLDivElement>(null);

	// Disabling the pressed button drops focus to <body>; bring it back after a failure.
	useEffect(() => {
		if (!open || busy || document.activeElement !== document.body) return;
		bodyRef.current?.querySelector("button")?.focus();
	}, [open, busy]);

	return (
		<Dialog open={open} onClose={() => !busy && onCancel()} ariaLabel={title}>
			{/* Handled here, ahead of the document listeners, so a dialog underneath stays open. */}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: Escape only */}
			<div
				ref={bodyRef}
				onKeyDown={(e) => {
					if (e.key !== "Escape") return;
					e.preventDefault();
					if (!busy) onCancel();
				}}
			>
				<h2 class="section-title m-0 mb-2">{title}</h2>
				<div class="text-sm text-text-muted mb-4">{children}</div>
				<ButtonRow class="flex justify-end gap-2">
					<Button variant="outline" disabled={busy} onClick={onCancel}>
						{cancelLabel}
					</Button>
					<Button variant={tone} disabled={busy || confirmDisabled} onClick={onConfirm}>
						{confirmLabel}
					</Button>
				</ButtonRow>
			</div>
		</Dialog>
	);
}
