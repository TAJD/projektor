// Loaded separately, once the button shows. Holds the dialog and the confirmation, both portalled to <body> because
// the top bar's scroll-hide transform would carry anything inside it off screen.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../../i18n";
import { formatIssueRef } from "../../lib/issue-ref";
import { currentProject } from "../../lib/project-context";
import { ApiError, ApiOfflineError, apiFetch } from "../../utils/api-client";
import { clearDraft, draftKey, loadDraft, saveDraft } from "../../utils/drafts";
import { issueUrl } from "../../utils/issue-url";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { Input } from "../ui/Input";
import { Portal } from "../ui/Popover";

export interface WritableProject {
	id: string;
	key: string;
	name: string;
}

export interface LayerProps {
	open: boolean;
	onClose: () => void;
	projects: WritableProject[];
	workspaceSlug: string;
}

interface State {
	title: string | null;
	// Memory only: project ids are never stored (localStorage policy).
	pickedId: string | null;
	saving: boolean;
	error: UiError | null;
	saved: { ref: string; href: string } | null;
}

const EMPTY: State = { title: null, pickedId: null, saving: false, error: null, saved: null };

// Module state, so closing the box or changing page neither loses the title nor allows a
// second save while the first is in flight.
let state = EMPTY;
const listeners = new Set<() => void>();

function update(patch: Partial<State>): void {
	state = { ...state, ...patch };
	for (const listener of listeners) listener();
}

export function __resetQuickCaptureForTests(): void {
	state = EMPTY;
	listeners.clear();
}

function useStore(): State {
	const [, setVersion] = useState(0);
	useLayoutEffect(() => {
		const listener = () => setVersion((v) => v + 1);
		listeners.add(listener);
		listener();
		return () => {
			listeners.delete(listener);
		};
	}, []);
	return state;
}

function errorMessage(e: unknown): UiError {
	if (e instanceof ApiOfflineError) return messageRef("quickCapture.offline");
	const detail = e instanceof ApiError ? e.detail : e instanceof Error ? e.message : String(e);
	return messageRef("quickCapture.saveFailed", { error: detail });
}

async function save(
	workspaceSlug: string,
	project: WritableProject,
	onSaved: () => void
): Promise<void> {
	const title = state.title?.trim();
	if (!title || state.saving) return;
	update({ saving: true, error: null });
	try {
		const created = await apiFetch<{ id: string; number: number }>("/api/issues", {
			method: "POST",
			workspaceSlug,
			body: { projectId: project.id, title },
		});
		clearDraft(draftKey(workspaceSlug, "quick-capture", "title"));
		update({
			saving: false,
			title: "",
			pickedId: null,
			saved: {
				ref: formatIssueRef(project.key, created.number),
				href: issueUrl(project.key, created.number, title, created.id),
			},
		});
		onSaved();
	} catch (e) {
		update({ saving: false, error: errorMessage(e) });
	}
}

export function QuickCaptureLayer({ open, onClose, projects, workspaceSlug }: LayerProps) {
	const { title, pickedId, saving, error, saved } = useStore();
	const key = draftKey(workspaceSlug, "quick-capture", "title");
	const current = currentProject.value?.id;
	const project =
		projects.find((p) => p.id === pickedId) ??
		projects.find((p) => p.id === current) ??
		projects[0];
	// Stable identity: the dialog rebinds its key handler when this changes.
	const close = useCallback(() => onClose(), []);
	const formRef = useRef<HTMLFormElement>(null);

	// Before paint: a letter typed straight after the shortcut must reach the box, and must not
	// replace a kept title that hasn't been restored yet.
	useLayoutEffect(() => {
		if (!open) return;
		const kept = state.title || loadDraft(key) || "";
		update({ saved: null, title: kept, ...(kept ? {} : { pickedId: null }) });
		formRef.current?.querySelector("input")?.focus();
	}, [open]);

	useEffect(() => () => update({ saved: null }), []);

	function submit(e: Event) {
		e.preventDefault();
		if (project) save(workspaceSlug, project, close);
	}

	return (
		<Portal
			into={document.body}
			vnode={
				<div>
					<Dialog
						open={open}
						onClose={close}
						ariaLabel={t("quickCapture.label")}
						panelClass="bg-bg border border-border rounded-lg p-4 w-full max-w-[480px] max-h-[90dvh] overflow-y-auto mx-4 max-sm:self-start max-sm:mx-2 max-sm:mt-2"
					>
						<form ref={formRef} onSubmit={submit} class="flex flex-col gap-3">
							<Input
								type="text"
								aria-label={t("quickCapture.field.title")}
								placeholder={t("quickCapture.placeholder")}
								maxLength={500}
								autoComplete="off"
								enterKeyHint="done"
								readOnly={saving}
								value={title ?? ""}
								onInput={(e) => {
									const value = e.currentTarget.value;
									saveDraft(key, value);
									update({ title: value, error: null });
								}}
								onKeyDown={(e) => {
									if (e.key === "Enter" && e.repeat) e.preventDefault();
								}}
							/>
							{error && (
								<p role="alert" class="m-0 text-sm" style={{ color: "var(--danger-text)" }}>
									{renderUiError(error)}
								</p>
							)}
							<Field label={t("quickCapture.field.project")} htmlFor="quick-capture-project" flush>
								<select
									id="quick-capture-project"
									class="select-native w-full"
									value={project?.id}
									disabled={saving}
									onChange={(e) => update({ pickedId: e.currentTarget.value })}
								>
									{projects.map((p) => (
										<option key={p.id} value={p.id}>
											{p.name}
										</option>
									))}
								</select>
							</Field>
							<div class="flex justify-end gap-2">
								<button type="button" class="btn btn-ghost" onClick={close}>
									{t("common.close")}
								</button>
								<button type="submit" class="btn btn-primary" disabled={saving || !title?.trim()}>
									{saving ? t("common.saving") : t("common.save")}
								</button>
							</div>
						</form>
					</Dialog>
					{/* Always present, so screen readers hear what appears inside it. */}
					<div role="status" class="quick-capture-status">
						{saved && (
							<div class="quick-capture-toast">
								<span>
									{t("quickCapture.saved")} <a href={saved.href}>{saved.ref}</a>
								</span>
								<a href={saved.href}>{t("quickCapture.addDetails")}</a>
								<button
									type="button"
									class="btn btn-ghost btn-icon"
									aria-label={t("common.dismiss")}
									onClick={() => update({ saved: null })}
								>
									×
								</button>
							</div>
						)}
						{error && !open && <div class="quick-capture-toast">{renderUiError(error)}</div>}
					</div>
				</div>
			}
		/>
	);
}
