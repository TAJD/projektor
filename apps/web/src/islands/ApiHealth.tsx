import { useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { apiFetch } from "../utils/api-client";

type HealthStatus = "checking" | "ok" | "unreachable";

// Evaluated at render time so the label follows the active locale.
const STATUS_LABELS: Record<HealthStatus, () => string> = {
	checking: () => t("ui.apiStatusChecking"),
	ok: () => t("ui.apiStatusOk"),
	unreachable: () => t("ui.apiStatusUnreachable"),
};

export default function ApiHealth() {
	const [status, setStatus] = useState<HealthStatus>("checking");

	useEffect(() => {
		apiFetch("/api/health")
			.then(() => "ok" as const)
			.catch(() => "unreachable" as const)
			.then(setStatus);
	}, []);

	return (
		<p class="text-sm text-text-muted">{t("ui.apiStatus", { status: STATUS_LABELS[status]() })}</p>
	);
}
