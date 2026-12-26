import { type MessageKey, t } from "../i18n";

const PRIORITY_LABEL_KEYS: Record<string, MessageKey> = {
	urgent: "shared.priorityOption.urgent",
	high: "shared.priorityOption.high",
	medium: "shared.priorityOption.medium",
	low: "shared.priorityOption.low",
	none: "shared.priorityOption.none",
};

export const PRIORITY_OPTIONS = (["urgent", "high", "medium", "low", "none"] as const).map((p) => ({
	value: p,
	get label() {
		return t(PRIORITY_LABEL_KEYS[p]);
	},
}));
