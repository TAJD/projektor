import { t } from "../i18n";
import { useIsDeploymentAdmin } from "../utils/deployment-admin";
import { LockClosedIcon } from "./ui/icons";
// PROJ-315: shared empty-state shown when a non-admin caller has no project
// access yet. Rendered by ProjectList, IssueList, and WikiPage in place of their
// normal empty list so the surface reads as "waiting on an admin", not "empty".
export default function AccessPending() {
	const isDeploymentAdmin = useIsDeploymentAdmin();
	return (
		<div
			role="status"
			class="flex flex-col items-center gap-3 text-center max-w-md mx-auto py-16 px-6"
		>
			<div
				aria-hidden="true"
				class={
					"flex items-center justify-center w-12 h-12 rounded-full bg-surface " +
					"border border-border text-2xl"
				}
			>
				<LockClosedIcon className="h-6 w-6" aria-hidden="true" />
			</div>
			<h2 class="section-title m-0">{t("ui.accessPending")}</h2>
			<p class="m-0 text-sm text-text-muted">{t("ui.accessPendingBody")}</p>
			{isDeploymentAdmin && (
				<a href="/settings/deployment" class="text-sm">
					{t("deployment.nav")}
				</a>
			)}
		</div>
	);
}
