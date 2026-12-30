import { useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { apiFetch } from "../utils/api-client";
import { LockClosedIcon } from "./ui/icons";

const ADD_COMMAND = `wrangler d1 execute projektor --remote --command "INSERT OR IGNORE INTO deployment_admins (email, added_at) VALUES ('you@example.com', unixepoch())"`;

export function useNeedsAdministrator(workspaceSlug: string | undefined): boolean {
	const [needed, setNeeded] = useState(false);

	useEffect(() => {
		let cancelled = false;
		apiFetch<{ needsAdministrator?: boolean }>("/auth/me", { workspaceSlug, on401: "throw" })
			.then((me) => {
				if (!cancelled) setNeeded(me.needsAdministrator === true);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug]);

	return needed;
}

export default function NoAdministrator() {
	return (
		<div
			role="status"
			class="flex flex-col items-center gap-3 text-center max-w-xl mx-auto py-16 px-6"
		>
			<LockClosedIcon className="h-8 w-8" aria-hidden="true" />
			<h2 class="section-title m-0">{t("ui.noAdministratorTitle")}</h2>
			<p class="m-0 text-sm text-text-muted">{t("ui.noAdministratorBody")}</p>
			<code class="block w-full text-left text-xs whitespace-pre-wrap [overflow-wrap:anywhere] bg-surface border border-border rounded p-3">
				{ADD_COMMAND}
			</code>
		</div>
	);
}
