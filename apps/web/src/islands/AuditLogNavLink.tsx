import { t } from "../i18n";
import { useIsWorkspaceAdmin } from "../utils/workspace-role";

// The sidebar is static HTML shared by everyone, so the owner/admin-only link is an island.
export function AuditLogNavLink({
	active,
	workspaceSlug,
}: Readonly<{ active?: boolean; workspaceSlug?: string }>) {
	if (!useIsWorkspaceAdmin(workspaceSlug)) return null;
	return (
		<span class="sidebar-link-row">
			<a
				href="/settings/audit-log"
				class={active ? "sidebar-link active" : "sidebar-link"}
				aria-current={active ? "page" : undefined}
				aria-label={t("auditLog.nav")}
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
					<path d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
				</svg>
				<span class="link-label">{t("auditLog.nav")}</span>
			</a>
		</span>
	);
}
