import { t } from "../i18n";
import { useIsWorkspaceAdmin } from "../utils/workspace-role";

// Like AuditLogNavLink: the sidebar is static, so the owner/admin-only link is an island.
export function SprintFieldsNavLink({
	active,
	workspaceSlug,
}: Readonly<{ active?: boolean; workspaceSlug?: string }>) {
	if (!useIsWorkspaceAdmin(workspaceSlug)) return null;
	return (
		<span class="sidebar-link-row">
			<a
				href="/settings/sprint-fields"
				class={active ? "sidebar-link active" : "sidebar-link"}
				aria-current={active ? "page" : undefined}
				aria-label={t("settings.sprintFields.nav")}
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
					<path d="M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75zm0 5.25h.007v.008H3.75zm0 5.25h.007v.008H3.75z" />
				</svg>
				<span class="link-label">{t("settings.sprintFields.nav")}</span>
			</a>
		</span>
	);
}
