import { t } from "../i18n";
import { Button } from "./ui/Button";

type GrantRole = "viewer" | "member" | "admin";

export type AccessSource =
	| { kind: "group"; groupId: string; groupName: string; role: GrantRole }
	| { kind: "direct"; role: GrantRole };

export interface MemberAccess {
	userId: string;
	everyProject: boolean;
	projects: Array<{
		projectId: string;
		key: string;
		name: string;
		role: string;
		sources: AccessSource[];
	}>;
}

export function sourcesText(sources: readonly AccessSource[]): string {
	return sources
		.map((s) =>
			s.kind === "group"
				? t("settings.access.viaGroup", { name: s.groupName, role: s.role })
				: t("settings.access.direct", { role: s.role })
		)
		.join(" · ");
}

export function MemberAccessCell({
	member,
	access,
	busy,
	onRemoveDirect,
}: Readonly<{
	member: { id: string; name: string; email: string; role: string };
	access: MemberAccess | undefined;
	busy: boolean;
	onRemoveDirect: (projectId: string, userId: string) => void;
}>) {
	const projects = access?.projects ?? [];
	return (
		<div class="text-ui [overflow-wrap:anywhere]">
			{access?.everyProject && (
				<div class="text-text-muted">
					{t("settings.access.everyProject", { role: member.role })}
				</div>
			)}
			{!access?.everyProject && projects.length === 0 && (
				<div class="text-text-muted">{t("settings.access.none")}</div>
			)}
			{projects.map((p) => (
				<div key={p.projectId} class="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1">
					<span class="min-w-0">
						<span class="block text-text-base">
							{p.name} ({p.key}): {p.role}
						</span>
						<span class="block text-xs text-text-muted">{sourcesText(p.sources)}</span>
					</span>
					{p.sources.some((s) => s.kind === "direct") && (
						<Button
							type="button"
							variant="danger"
							size="sm"
							disabled={busy}
							aria-label={t("settings.access.removeDirectFor", {
								project: p.name,
								name: member.name || member.email,
							})}
							onClick={() => onRemoveDirect(p.projectId, member.id)}
						>
							{t("settings.access.removeDirect")}
						</Button>
					)}
				</div>
			))}
		</div>
	);
}
