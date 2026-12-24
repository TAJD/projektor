import { t } from "../../i18n";

export function Loading({
	text = t("common.loading"),
	class: extraClass = "text-sm text-text-muted",
}: Readonly<{ text?: string; class?: string }>) {
	return (
		<p role="status" class={extraClass}>
			{text}
		</p>
	);
}
