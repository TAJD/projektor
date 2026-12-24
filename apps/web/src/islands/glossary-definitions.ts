import { t } from "../i18n";

// PROJ-395: plain-language definitions for SDLC/PM jargon shown next to nav items and
// project tabs, for users unfamiliar with team-collaboration tooling. Same shape as
// metric-definitions.ts (PROJ-335) but a separate map — these terms describe app concepts,
// not computed metrics, so a shared "computation" field wouldn't apply.

export type GlossaryTermId = "sprint" | "epic" | "groups" | "tokens";

export interface GlossaryTerm {
	label: string;
	definition: string;
}

export const GLOSSARY_TERMS: Record<GlossaryTermId, GlossaryTerm> = {
	sprint: {
		get label() {
			return t("help.glossary.sprint.label");
		},
		get definition() {
			return t("help.glossary.sprint.definition");
		},
	},
	epic: {
		get label() {
			return t("help.glossary.epic.label");
		},
		get definition() {
			return t("help.glossary.epic.definition");
		},
	},
	groups: {
		get label() {
			return t("help.glossary.groups.label");
		},
		get definition() {
			return t("help.glossary.groups.definition");
		},
	},
	tokens: {
		get label() {
			return t("help.glossary.tokens.label");
		},
		get definition() {
			return t("help.glossary.tokens.definition");
		},
	},
};
