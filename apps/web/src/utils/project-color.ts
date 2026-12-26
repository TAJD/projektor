import type { JSX } from "preact";
import { t } from "../i18n";

/**
 * Preset palette for project colours — distinct hues readable on light and dark
 * backgrounds. Projects store any string (max 50 chars), but only hex values
 * are tinted; anything else renders untinted.
 */
export const PROJECT_COLORS: Array<{ name: string; value: string }> = [
	{
		get name() {
			return t("shared.color.red");
		},
		value: "#e5484d",
	},
	{
		get name() {
			return t("shared.color.orange");
		},
		value: "#f76b15",
	},
	{
		get name() {
			return t("shared.color.amber");
		},
		value: "#ffb224",
	},
	{
		get name() {
			return t("shared.color.green");
		},
		value: "#46a758",
	},
	{
		get name() {
			return t("shared.color.teal");
		},
		value: "#12a594",
	},
	{
		get name() {
			return t("shared.color.blue");
		},
		value: "#0090ff",
	},
	{
		get name() {
			return t("shared.color.purple");
		},
		value: "#8e4ec6",
	},
	{
		get name() {
			return t("shared.color.pink");
		},
		value: "#d6409f",
	},
];

const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** True only for a #rgb / #rrggbb value — the only values tinting understands. */
export function isProjectColor(value: string | null | undefined): value is string {
	return typeof value === "string" && HEX_RE.test(value);
}

/** Expand #rgb to #rrggbb so an alpha suffix can be appended safely. */
function normalizeHex(value: string): string {
	if (value.length === 4) {
		return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
	}
	return value;
}

/** Tint for the project key badge: coloured border + soft background. */
export function projectBadgeStyle(color: string | null | undefined): JSX.CSSProperties | undefined {
	if (!isProjectColor(color)) return undefined;
	const hex = normalizeHex(color);
	return { borderColor: hex, backgroundColor: `${hex}1f` };
}

/** Tint for an issue ref (mono text): the project colour as the text colour. */
export function projectRefStyle(color: string | null | undefined): JSX.CSSProperties | undefined {
	if (!isProjectColor(color)) return undefined;
	return { color };
}

/** Look a project's colour up from the loaded project list, by issue project id. */
export function projectColorForIssue(
	projects: ReadonlyArray<{ id: string; color?: string | null }>,
	projectId: string | null
): string | null {
	if (!projectId) return null;
	return projects.find((p) => p.id === projectId)?.color ?? null;
}
