import { t } from "../../i18n";
import { compareLocale } from "../../utils/locale-text";
import type { SelectOption } from "../ui/Select";

const WIKI_TYPE_FILTER_OPTIONS: SelectOption[] = [
	{
		value: "",
		get label() {
			return t("wiki.typeFilter.all");
		},
	},
	{
		value: "runbook",
		get label() {
			return t("wiki.typeFilter.runbook");
		},
	},
	{
		value: "adr",
		get label() {
			return t("wiki.typeFilter.adr");
		},
	},
	{
		value: "spec",
		get label() {
			return t("wiki.typeFilter.spec");
		},
	},
	{
		value: "note",
		get label() {
			return t("wiki.typeFilter.note");
		},
	},
];

const WIKI_WELL_KNOWN_TYPES = new Set(WIKI_TYPE_FILTER_OPTIONS.map((o) => o.value).filter(Boolean));

// PROJ-514: frontmatter `type` is freeform (PROJ-513) — merge in any other distinct
// types actually present in the workspace so pages using e.g. `type: whitepaper` stay
// discoverable, without losing the well-known values' friendly labels/ordering. Dedupe
// case-insensitively (frontmatter `type` is never case-normalized) so e.g. `Runbook`
// doesn't produce a second, visually-indistinguishable entry alongside the well-known
// lowercase `runbook`.
export function buildTypeFilterOptions(discoveredTypes: readonly string[]): SelectOption[] {
	const seen = new Set(Array.from(WIKI_WELL_KNOWN_TYPES).map((t) => t.toLowerCase()));
	const extras: string[] = [];
	for (const t of discoveredTypes) {
		if (!t) continue;
		const key = t.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		extras.push(t);
	}
	extras.sort((a, b) => compareLocale(a, b));
	return [...WIKI_TYPE_FILTER_OPTIONS, ...extras.map((t) => ({ value: t, label: t }))];
}

export const WIKI_STATUS_FILTER_OPTIONS: SelectOption[] = [
	{
		value: "",
		get label() {
			return t("wiki.statusFilter.all");
		},
	},
	{
		value: "draft",
		get label() {
			return t("wiki.statusFilter.draft");
		},
	},
	{
		value: "current",
		get label() {
			return t("wiki.statusFilter.current");
		},
	},
	{
		value: "stale",
		get label() {
			return t("wiki.statusFilter.stale");
		},
	},
	{
		value: "deprecated",
		get label() {
			return t("wiki.statusFilter.deprecated");
		},
	},
];
