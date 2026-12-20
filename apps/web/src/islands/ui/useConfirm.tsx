import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { ConfirmDialog } from "./ConfirmDialog";

export interface ConfirmRequest {
	title: string;
	confirmLabel: string;
	message: ComponentChildren;
	tone?: "danger" | "primary";
}

/** `await ask(…)` resolves to the answer; render `dialog` somewhere in the component. */
export function useConfirm() {
	const [pending, setPending] = useState<(ConfirmRequest & { done: (ok: boolean) => void }) | null>(
		null
	);
	const ask = (request: ConfirmRequest) =>
		new Promise<boolean>((done) => setPending({ ...request, done }));
	const answer = (ok: boolean) => {
		pending?.done(ok);
		setPending(null);
	};
	const dialog = (
		<ConfirmDialog
			open={pending !== null}
			title={pending?.title ?? ""}
			confirmLabel={pending?.confirmLabel ?? ""}
			tone={pending?.tone}
			onConfirm={() => answer(true)}
			onCancel={() => answer(false)}
		>
			{pending?.message}
		</ConfirmDialog>
	);
	return { ask, dialog };
}
