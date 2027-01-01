import { t } from "../../i18n";
import type { SaveState } from "./useAutosave";

const QUIET = ["visible", "saving", "draft"];

function describe(state: SaveState, needsPublishing: boolean): string {
	switch (state.kind) {
		case "saving":
			return t("common.saving");
		case "draft":
			return needsPublishing ? t("wiki.saveState.draftToPublish") : t("wiki.saveState.draft");
		case "failed":
			return t("wiki.saveState.failed", { error: state.error });
		case "visible":
			return t("wiki.saveState.visible");
		case "unsaved":
			return t("wiki.saveState.unsaved");
		case "offline":
			return t("wiki.saveState.offline");
		case "signedOut":
			return t("wiki.saveState.signedOut");
		case "changedByOther":
			return t("wiki.saveState.changedByOther");
	}
}

/** Who can see the text being edited. Always in view while the editor is. */
export function SaveStatus({
	state,
	needsPublishing,
}: {
	state: SaveState;
	needsPublishing: boolean;
}) {
	const text = describe(state, needsPublishing);
	const problem = !QUIET.includes(state.kind);
	return (
		<div
			id="wiki-save-status"
			class={[
				"sticky bottom-0 z-10 mt-2 border-t px-3 py-2 text-ui",
				problem ? "bg-warning-bg border-warning-border" : "bg-bg border-border text-text-muted",
			].join(" ")}
		>
			{text}
			{/* Read aloud only when something needs attention, not after every pause. */}
			<span role="status" class="sr-only">
				{problem ? text : ""}
			</span>
		</div>
	);
}
