import { t } from "../i18n";
import { useIsDeploymentAdmin } from "../utils/deployment-admin";

export function DeploymentNavLink({
	active,
	workspaceSlug,
}: Readonly<{ active?: boolean; workspaceSlug?: string }>) {
	if (!useIsDeploymentAdmin(workspaceSlug)) return null;
	return (
		<span class="sidebar-link-row">
			<a
				href="/settings/deployment"
				class={active ? "sidebar-link active" : "sidebar-link"}
				aria-current={active ? "page" : undefined}
				aria-label={t("deployment.nav")}
			>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M5.25 14.25h13.5m-13.5 0a3 3 0 0 1-3-3m3 3a3 3 0 1 0 0 6h13.5a3 3 0 1 0 0-6m-16.5-3a3 3 0 0 1 3-3h13.5a3 3 0 0 1 3 3m-19.5 0 2.1-6.3a3 3 0 0 1 2.85-2.05h9.6a3 3 0 0 1 2.85 2.05l2.1 6.3" />
				</svg>
				<span class="link-label">{t("deployment.nav")}</span>
			</a>
		</span>
	);
}
