import type { Dispatch, StateUpdater } from "preact/hooks";
import { useState } from "preact/hooks";
import { type MessageKey, t } from "../../i18n";
import { formatDate } from "../../lib/date";
import { apiFetch } from "../../utils/api-client";
import { dateInputToUnix, unixToDateInput } from "../../utils/date-input";
import { sprintBoardUrl } from "../../utils/issue-url";
import type { BacklogSprint, Issue } from "../board-utils";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { Field } from "../ui/Field";
import { FormError } from "../ui/FormError";
import { Input } from "../ui/Input";
import { XMarkIcon } from "../ui/icons";

export interface SprintDetail {
	id: string;
	number: number;
	name: string;
	status: "planned" | "active" | "completed";
	startDate: number | null;
	endDate: number | null;
	goal: string | null;
	projectId: string;
}

const tsToDateInput = unixToDateInput;

const SPRINT_STATUS_KEYS: Record<SprintDetail["status"], MessageKey> = {
	planned: "issues.sprint.status.planned",
	active: "issues.sprint.status.active",
	completed: "issues.sprint.status.completed",
};

function sprintStatusStyle(status: SprintDetail["status"]): {
	background: string;
	color: string;
	borderColor: string;
} {
	if (status === "active") {
		return {
			background: "var(--sprint-active-bg)",
			color: "var(--status-in-progress)",
			borderColor: "var(--sprint-active-border)",
		};
	}
	if (status === "completed") {
		return {
			background: "var(--sprint-completed-bg)",
			color: "var(--status-done)",
			borderColor: "var(--sprint-completed-border)",
		};
	}
	return { background: "var(--surface)", color: "var(--text-muted)", borderColor: "var(--border)" };
}

function SprintProgress({ issues }: { issues: Issue[] }) {
	const doneCount = issues.filter((i) => i.status_category === "done").length;
	const totalCount = issues.length;
	if (totalCount === 0) return null;
	const pct = Math.round((doneCount / totalCount) * 100);
	return (
		<div class="mt-2">
			<div class="flex justify-between text-xs text-text-muted mb-1">
				<span>{t("issues.sprint.progress", { done: doneCount, total: totalCount })}</span>
				<span>{t("issues.sprint.progressPercent", { percent: pct / 100 })}</span>
			</div>
			<div class="h-1.5 bg-bg rounded-full overflow-hidden border border-border">
				<div
					class="h-full rounded-full transition-[width] duration-300 bg-accent"
					style={{ width: `${pct}%` }}
				/>
			</div>
		</div>
	);
}

interface SprintBannerProps {
	sprintDetail: SprintDetail;
	projectKey: string;
	sprintEditing: boolean;
	setSprintEditing: Dispatch<StateUpdater<boolean>>;
	sprintEditName: string;
	setSprintEditName: Dispatch<StateUpdater<string>>;
	sprintEditGoal: string;
	setSprintEditGoal: Dispatch<StateUpdater<string>>;
	sprintEditStatus: "planned" | "active" | "completed";
	setSprintEditStatus: Dispatch<StateUpdater<"planned" | "active" | "completed">>;
	sprintEditStart: string;
	setSprintEditStart: Dispatch<StateUpdater<string>>;
	sprintEditEnd: string;
	setSprintEditEnd: Dispatch<StateUpdater<string>>;
	sprintEditSaving: boolean;
	sprintEditError: string | null;
	saveSprintEdit: (e: Event) => void;
	openSprintEdit: () => void;
	setFilterSprintId: Dispatch<StateUpdater<string>>;
	issues: Issue[];
}

const SPRINT_EDIT_INPUT_CLASS = "font-normal normal-case tracking-normal mt-[0.2rem]";

function SprintEditFields({
	sprintEditName,
	setSprintEditName,
	sprintEditStatus,
	setSprintEditStatus,
	sprintEditStart,
	setSprintEditStart,
	sprintEditEnd,
	setSprintEditEnd,
}: Pick<
	SprintBannerProps,
	| "sprintEditName"
	| "setSprintEditName"
	| "sprintEditStatus"
	| "setSprintEditStatus"
	| "sprintEditStart"
	| "setSprintEditStart"
	| "sprintEditEnd"
	| "setSprintEditEnd"
>) {
	return (
		<div class="flex gap-3 flex-wrap items-end">
			<div class="flex-1 min-w-[160px]">
				<Field label={t("issues.field.name")} htmlFor="sprint-edit-name" required flush>
					<Input
						id="sprint-edit-name"
						type="text"
						value={sprintEditName}
						onInput={(e) => setSprintEditName((e.target as HTMLInputElement).value)}
						required
						maxLength={255}
						class={`w-full ${SPRINT_EDIT_INPUT_CLASS}`}
					/>
				</Field>
			</div>
			<div>
				<Field label={t("issues.field.status")} htmlFor="sprint-edit-status" flush>
					<select
						id="sprint-edit-status"
						value={sprintEditStatus}
						onChange={(e) =>
							setSprintEditStatus(
								(e.target as HTMLSelectElement).value as "planned" | "active" | "completed"
							)
						}
						class={`select-native cursor-pointer ${SPRINT_EDIT_INPUT_CLASS}`}
					>
						<option value="planned">{t("issues.sprint.statusOption.planned")}</option>
						<option value="active">{t("issues.sprint.statusOption.active")}</option>
						<option value="completed">{t("issues.sprint.statusOption.completed")}</option>
					</select>
				</Field>
			</div>
			<div>
				<Field label={t("issues.field.startDate")} htmlFor="sprint-edit-start-date" flush>
					<Input
						id="sprint-edit-start-date"
						type="date"
						value={sprintEditStart}
						onInput={(e) => setSprintEditStart((e.target as HTMLInputElement).value)}
						class={SPRINT_EDIT_INPUT_CLASS}
					/>
				</Field>
			</div>
			<div>
				<Field label={t("issues.field.endDate")} htmlFor="sprint-edit-end-date" flush>
					<Input
						id="sprint-edit-end-date"
						type="date"
						value={sprintEditEnd}
						onInput={(e) => setSprintEditEnd((e.target as HTMLInputElement).value)}
						class={SPRINT_EDIT_INPUT_CLASS}
					/>
				</Field>
			</div>
		</div>
	);
}

function SprintEditForm({
	sprintEditName,
	setSprintEditName,
	sprintEditGoal,
	setSprintEditGoal,
	sprintEditStatus,
	setSprintEditStatus,
	sprintEditStart,
	setSprintEditStart,
	sprintEditEnd,
	setSprintEditEnd,
	sprintEditSaving,
	sprintEditError,
	saveSprintEdit,
	setSprintEditing,
}: Omit<
	SprintBannerProps,
	"sprintDetail" | "openSprintEdit" | "setFilterSprintId" | "issues" | "sprintEditing"
>) {
	return (
		<form onSubmit={saveSprintEdit}>
			{sprintEditError && <FormError class="mb-2">{sprintEditError}</FormError>}
			<div class="flex flex-col gap-3">
				<SprintEditFields
					sprintEditName={sprintEditName}
					setSprintEditName={setSprintEditName}
					sprintEditStatus={sprintEditStatus}
					setSprintEditStatus={setSprintEditStatus}
					sprintEditStart={sprintEditStart}
					setSprintEditStart={setSprintEditStart}
					sprintEditEnd={sprintEditEnd}
					setSprintEditEnd={setSprintEditEnd}
				/>
				<div>
					<Field label={t("issues.field.goal")} htmlFor="sprint-edit-goal" flush>
						<Input
							id="sprint-edit-goal"
							type="text"
							value={sprintEditGoal}
							onInput={(e) => setSprintEditGoal((e.target as HTMLInputElement).value)}
							maxLength={2000}
							placeholder={t("issues.sprint.goalPlaceholder")}
							class={`w-full ${SPRINT_EDIT_INPUT_CLASS}`}
						/>
					</Field>
				</div>
				<div class="flex gap-2">
					<Button
						type="submit"
						variant="primary"
						disabled={sprintEditSaving || !sprintEditName.trim()}
					>
						{sprintEditSaving ? t("common.saving") : t("common.save")}
					</Button>
					<Button type="button" variant="outline" onClick={() => setSprintEditing(false)}>
						{t("common.cancel")}
					</Button>
				</div>
			</div>
		</form>
	);
}

function SprintBannerView({
	sprintDetail,
	projectKey,
	openSprintEdit,
	setFilterSprintId,
	issues,
}: Pick<
	SprintBannerProps,
	"sprintDetail" | "projectKey" | "openSprintEdit" | "setFilterSprintId" | "issues"
>) {
	return (
		<>
			<div class="flex items-center gap-2 flex-wrap">
				<span class="font-semibold text-text-base">{sprintDetail.name}</span>
				<Badge
					class="font-semibold badge-pill capitalize border"
					style={sprintStatusStyle(sprintDetail.status)}
				>
					{t(SPRINT_STATUS_KEYS[sprintDetail.status])}
				</Badge>
				{sprintDetail.startDate && (
					<span class="text-sm text-text-muted">
						{formatDate(sprintDetail.startDate)}
						{" – "}
						{sprintDetail.endDate ? formatDate(sprintDetail.endDate) : t("issues.sprint.ongoing")}
					</span>
				)}
				<Button variant="outline" onClick={openSprintEdit}>
					{t("common.edit")}
				</Button>
				<CopyButton
					text={`${window.location.origin}${sprintBoardUrl(projectKey, sprintDetail)}`}
					label={t("issues.sprint.copyLinkLabel", { sprint: sprintDetail.name })}
					idleText={t("common.copyLink")}
				/>
				<Button variant="outline" class="ml-auto" onClick={() => setFilterSprintId("")}>
					<XMarkIcon className="h-4 w-4" aria-hidden="true" /> {t("issues.sprint.clear")}
				</Button>
			</div>
			{sprintDetail.goal && <p class="mt-1 text-sm text-text-muted m-0">{sprintDetail.goal}</p>}
			<SprintProgress issues={issues} />
		</>
	);
}

function SprintBanner(props: SprintBannerProps) {
	return (
		<div class="mb-4 px-[0.875rem] py-[0.625rem] bg-surface border border-border rounded-md">
			{props.sprintEditing ? <SprintEditForm {...props} /> : <SprintBannerView {...props} />}
		</div>
	);
}

interface SprintBannerSectionProps {
	filterSprintId: string;
	projectKey: string;
	sprintDetail: SprintDetail | null;
	setSprintDetail: Dispatch<StateUpdater<SprintDetail | null>>;
	setSprints: Dispatch<StateUpdater<BacklogSprint[]>>;
	setFilterSprintId: Dispatch<StateUpdater<string>>;
	workspaceSlug?: string;
	issues: Issue[];
}

/** Wraps SprintBanner with its own edit-form state, isolated from the parent list. */
export default function SprintBannerSection({
	filterSprintId,
	projectKey,
	sprintDetail,
	setSprintDetail,
	setSprints,
	setFilterSprintId,
	workspaceSlug,
	issues,
}: SprintBannerSectionProps) {
	const [sprintEditing, setSprintEditing] = useState(false);
	const [sprintEditName, setSprintEditName] = useState("");
	const [sprintEditGoal, setSprintEditGoal] = useState("");
	const [sprintEditStatus, setSprintEditStatus] = useState<"planned" | "active" | "completed">(
		"planned"
	);
	const [sprintEditStart, setSprintEditStart] = useState("");
	const [sprintEditEnd, setSprintEditEnd] = useState("");
	const [sprintEditSaving, setSprintEditSaving] = useState(false);
	const [sprintEditError, setSprintEditError] = useState<string | null>(null);

	function openSprintEdit() {
		if (!sprintDetail) return;
		setSprintEditName(sprintDetail.name);
		setSprintEditGoal(sprintDetail.goal ?? "");
		setSprintEditStatus(sprintDetail.status);
		setSprintEditStart(sprintDetail.startDate ? tsToDateInput(sprintDetail.startDate) : "");
		setSprintEditEnd(sprintDetail.endDate ? tsToDateInput(sprintDetail.endDate) : "");
		setSprintEditError(null);
		setSprintEditing(true);
	}

	async function saveSprintEdit(e: Event) {
		e.preventDefault();
		if (!sprintDetail) return;
		setSprintEditSaving(true);
		setSprintEditError(null);
		try {
			const body: Record<string, unknown> = { name: sprintEditName.trim() };
			body.goal = sprintEditGoal.trim() || null;
			body.status = sprintEditStatus;
			// PROJ-875: local midnight, matching tsToDateInput — no day shift west of UTC.
			body.startDate = dateInputToUnix(sprintEditStart);
			body.endDate = dateInputToUnix(sprintEditEnd);
			await apiFetch(`/api/sprints/${sprintDetail.id}`, { method: "PATCH", workspaceSlug, body });
			const updated: SprintDetail = {
				...sprintDetail,
				name: sprintEditName.trim(),
				goal: sprintEditGoal.trim() || null,
				status: sprintEditStatus,
				startDate: sprintEditStart ? Math.floor(new Date(sprintEditStart).getTime() / 1000) : null,
				endDate: sprintEditEnd ? Math.floor(new Date(sprintEditEnd).getTime() / 1000) : null,
			};
			setSprintDetail(updated);
			setSprints((prev) =>
				prev.map((s) =>
					s.id === updated.id ? { ...s, name: updated.name, status: updated.status } : s
				)
			);
			setSprintEditing(false);
		} catch (err) {
			setSprintEditError(String(err));
		} finally {
			setSprintEditSaving(false);
		}
	}

	if (!filterSprintId || !sprintDetail) return null;

	return (
		<SprintBanner
			sprintDetail={sprintDetail}
			projectKey={projectKey}
			sprintEditing={sprintEditing}
			setSprintEditing={setSprintEditing}
			sprintEditName={sprintEditName}
			setSprintEditName={setSprintEditName}
			sprintEditGoal={sprintEditGoal}
			setSprintEditGoal={setSprintEditGoal}
			sprintEditStatus={sprintEditStatus}
			setSprintEditStatus={setSprintEditStatus}
			sprintEditStart={sprintEditStart}
			setSprintEditStart={setSprintEditStart}
			sprintEditEnd={sprintEditEnd}
			setSprintEditEnd={setSprintEditEnd}
			sprintEditSaving={sprintEditSaving}
			sprintEditError={sprintEditError}
			saveSprintEdit={saveSprintEdit}
			openSprintEdit={openSprintEdit}
			setFilterSprintId={setFilterSprintId}
			issues={issues}
		/>
	);
}
