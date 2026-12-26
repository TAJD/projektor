import { t } from "../../i18n";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { XMarkIcon } from "../ui/icons";
import Select, { type SelectOption } from "../ui/Select";
import type { useSavedViews } from "./useSavedViews";

type Saved = ReturnType<typeof useSavedViews>;

// PROJ-565: Select's option renderer now supports a per-item trailing action, so this no
// longer needs its own hand-rolled trigger/menu — Select owns positioning, outside-click,
// and keyboard handling in one shared place instead of duplicating it here.
function ViewsMenu({ saved }: { saved: Saved }) {
	const { savedViews, activeViewName, applyView, deleteView } = saved;
	if (savedViews.length === 0) return null;

	const options: SelectOption[] = savedViews.map((v) => ({
		value: v.name,
		label: v.name,
		action: {
			ariaLabel: t("issues.saved.deleteView", { view: v.name }),
			onClick: () => deleteView(v.name),
		},
	}));

	return (
		<Select
			value={activeViewName ?? ""}
			options={options}
			onChange={(name) => {
				const view = savedViews.find((v) => v.name === name);
				if (view) applyView(view);
			}}
			ariaLabel={t("issues.saved.viewsLabel")}
			placeholder={t("issues.saved.viewsPlaceholder")}
		/>
	);
}

function SaveViewControl({ saved }: { saved: Saved }) {
	const { showSaveInput, setShowSaveInput, saveViewName, setSaveViewName, doSaveView } = saved;

	if (!showSaveInput) {
		return (
			<Button variant="outline" onClick={() => setShowSaveInput(true)}>
				{t("issues.saved.saveView")}
			</Button>
		);
	}

	return (
		<div class="flex items-center gap-1">
			<Input
				type="text"
				value={saveViewName}
				onInput={(e) => setSaveViewName((e.target as HTMLInputElement).value)}
				onKeyDown={(e: KeyboardEvent) => {
					if (e.key === "Enter") doSaveView();
					if (e.key === "Escape") {
						setSaveViewName("");
						setShowSaveInput(false);
					}
				}}
				placeholder={t("issues.saved.viewName")}
				autoFocus
				class="w-32"
			/>
			<Button variant="outline" onClick={doSaveView}>
				{t("common.save")}
			</Button>
			<Button
				variant="outline"
				aria-label={t("issues.saved.cancelSave")}
				onClick={() => {
					setSaveViewName("");
					setShowSaveInput(false);
				}}
			>
				<XMarkIcon className="h-4 w-4" aria-hidden="true" />
			</Button>
		</div>
	);
}

/** Views dropdown (apply/delete saved views) + the "Save view" button/input. */
export default function SavedViewsControl({ saved }: { saved: Saved }) {
	return (
		<>
			<ViewsMenu saved={saved} />
			<SaveViewControl saved={saved} />
		</>
	);
}
