import { useState } from "preact/hooks";
import { t } from "../i18n";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";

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
	currentUserId,
	onRemoveDirect,
}: Readonly<{
	member: { id: string; name: string; email: string; role: string };
	access: MemberAccess | undefined;
	busy: boolean;
	currentUserId: string | null;
	onRemoveDirect: (projectId: string, userId: string) => void;
}>) {
	const projects = access?.projects ?? [];
	const [pending, setPending] = useState<MemberAccess["projects"][number] | null>(null);
	const self = currentUserId === member.id;
	const name = member.name || member.email;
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
								name,
							})}
							onClick={() => setPending(p)}
						>
							{t("settings.access.removeDirect")}
						</Button>
					)}
				</div>
			))}
			{pending && (
				<ConfirmDialog
					open
					title={t(self ? "projects.access.removeSelfTitle" : "projects.access.removeTitle")}
					confirmLabel={t("projects.access.confirmRemove")}
					busy={busy}
					onConfirm={() => {
						setPending(null);
						onRemoveDirect(pending.projectId, member.id);
					}}
					onCancel={() => setPending(null)}
				>
					<p class="m-0 text-sm text-text-base">
						{self
							? t("projects.access.removeSelfWarning")
							: t("projects.access.removePrompt", { name })}
					</p>
					<p class="m-0 mt-2 text-sm text-text-base">
						{pending.name} ({pending.key})
					</p>
				</ConfirmDialog>
			)}
		</div>
	);
}
