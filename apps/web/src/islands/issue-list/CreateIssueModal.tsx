import type { Dispatch, StateUpdater } from "preact/hooks";
import { useCallback } from "preact/hooks";
import { t } from "../../i18n";
import type { ProjectTag } from "../../lib/project-tags";
import { PRIORITY_OPTIONS } from "../../utils/issue-utils";
import type { TaskStatus } from "../board-utils";
import type { Member, SprintOption } from "../issue-detail-helpers";
import MarkdownEditor from "../LazyMarkdownEditor";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { FormError } from "../ui/FormError";
import { Input } from "../ui/Input";
import MultiSelect from "../ui/MultiSelect";
import Select from "../ui/Select";
import TagPicker from "../ui/TagPicker";
import type { ProjectMeta } from "./types";

interface CreateIssueModalProps {
	createTitle: string;
	setCreateTitle: Dispatch<StateUpdater<string>>;
	createBody: string;
	setCreateBody: Dispatch<StateUpdater<string>>;
	createPriority: string;
	setCreatePriority: Dispatch<StateUpdater<string>>;
	createProjectId: string;
	setCreateProjectId: (projectId: string) => void;
	createTypeId: string;
	setCreateTypeId: Dispatch<StateUpdater<string>>;
	createStatusId: string;
	setCreateStatusId: Dispatch<StateUpdater<string>>;
	createAssigneeIds: string[];
	setCreateAssigneeIds: Dispatch<StateUpdater<string[]>>;
	createSprintId: string;
	setCreateSprintId: Dispatch<StateUpdater<string>>;
	createTags: string[];
	setCreateTags: Dispatch<StateUpdater<string[]>>;
	projectTags: ProjectTag[] | null;
	members: Member[];
	sprints: SprintOption[];
	createError: string | null;
	submittingCreate: boolean;
	submitCreate: (e: Event) => void;
	setShowCreateModal: Dispatch<StateUpdater<boolean>>;
	projects: ProjectMeta[];
	taskTypes: Array<{ id: string; key: string; name: string }>;
	statuses: TaskStatus[];
}

/** "Default (Backlog)" — says which status "default" actually means. */
export function defaultStatusLabel(statuses: readonly TaskStatus[]): string {
	const def = statuses.find((s) => s.is_default === 1);
	return def ? t("issues.statusDefaultWithName", { name: def.name }) : t("issues.statusDefault");
}

function CreateIssueModalFields({
	createPriority,
	setCreatePriority,
	createProjectId,
	setCreateProjectId,
	createTypeId,
	setCreateTypeId,
	createStatusId,
	setCreateStatusId,
	createAssigneeIds,
	setCreateAssigneeIds,
	createSprintId,
	setCreateSprintId,
	createTags,
	setCreateTags,
	projectTags,
	members,
	sprints,
	projects,
	taskTypes,
	statuses,
}: Omit<
	CreateIssueModalProps,
	| "createTitle"
	| "setCreateTitle"
	| "createBody"
	| "setCreateBody"
	| "createError"
	| "submittingCreate"
	| "submitCreate"
	| "setShowCreateModal"
>) {
	return (
		<div class="flex gap-3 mb-5 flex-wrap items-end">
			{projects.length > 1 && (
				<Field label={t("issues.field.project")}>
					<Select
						ariaLabel={t("issues.create.selectProject")}
						value={createProjectId}
						onChange={setCreateProjectId}
						options={projects.map((p) => ({ value: p.id, label: p.name }))}
					/>
				</Field>
			)}

			<Field label={t("issues.field.priority")}>
				<Select
					ariaLabel={t("issues.create.selectPriority")}
					value={createPriority}
					onChange={setCreatePriority}
					capitalize
					options={PRIORITY_OPTIONS}
					buttonStyle={{
						background: `var(--priority-${createPriority}-bg, var(--priority-low-bg))`,
						color: `var(--priority-${createPriority}-text, var(--text-muted))`,
						fontWeight: 500,
						borderColor: "transparent",
					}}
				/>
			</Field>

			{taskTypes.length > 0 && (
				<Field label={t("issues.field.type")}>
					<Select
						ariaLabel={t("issues.create.selectType")}
						value={createTypeId}
						onChange={setCreateTypeId}
						options={[
							{ value: "", label: t("issues.create.noType") },
							...taskTypes.map((type) => ({ value: type.id, label: type.name })),
						]}
					/>
				</Field>
			)}

			{statuses.length > 0 && (
				<Field label={t("issues.field.status")}>
					<Select
						ariaLabel={t("issues.create.selectStatus")}
						value={createStatusId}
						onChange={setCreateStatusId}
						options={[
							{ value: "", label: defaultStatusLabel(statuses) },
							...statuses.map((s) => ({ value: s.id, label: s.name })),
						]}
					/>
				</Field>
			)}

			{members.length > 0 && (
				<Field label={t("issues.field.assignees")}>
					<MultiSelect
						ariaLabel={t("issues.create.selectAssignees")}
						values={createAssigneeIds}
						onChange={setCreateAssigneeIds}
						options={members.map((m) => ({ value: m.id, label: m.name ?? m.email }))}
					/>
				</Field>
			)}

			{sprints.length > 0 && (
				<Field label={t("issues.field.sprint")}>
					<Select
						ariaLabel={t("issues.create.selectSprint")}
						value={createSprintId}
						onChange={setCreateSprintId}
						options={[
							{ value: "", label: t("issues.create.noSprint") },
							...sprints.map((s) => ({ value: s.id, label: s.name })),
						]}
					/>
				</Field>
			)}

			{createProjectId && (
				<Field label={t("issues.field.tags")} class="basis-full min-w-0">
					<TagPicker
						ariaLabel={t("issues.field.tags")}
						values={createTags}
						knownTags={projectTags ?? []}
						onChange={setCreateTags}
					/>
				</Field>
			)}
		</div>
	);
}

export default function CreateIssueModal(props: CreateIssueModalProps) {
	const {
		createTitle,
		setCreateTitle,
		createBody,
		setCreateBody,
		createError,
		submittingCreate,
		submitCreate,
		setShowCreateModal,
		createProjectId,
	} = props;
	const close = useCallback(() => setShowCreateModal(false), [setShowCreateModal]);
	return (
		<Dialog
			open
			onClose={close}
			ariaLabel={t("issues.create.dialogLabel")}
			// CD-294: dvh, not vh — iOS never shrinks vh for the keyboard, which pushed the
			// action row below the fold. On phones this is a full-height sheet.
			panelClass={[
				"bg-bg border border-border rounded-lg w-full max-w-[660px] max-h-[80dvh] mx-4",
				"flex flex-col overflow-hidden",
				"max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:rounded-none max-sm:mx-0",
			].join(" ")}
		>
			<h2 class="section-title shrink-0 px-6 pt-6 pb-4">{t("issues.create")}</h2>

			<form onSubmit={submitCreate} class="flex flex-col flex-1 min-h-0">
				<div class="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6">
					{createError && <FormError class="mb-3">{createError}</FormError>}

					<div class="mb-[0.875rem]">
						<Field label={t("issues.field.title")} htmlFor="create-issue-title" required flush>
							<Input
								id="create-issue-title"
								type="text"
								value={createTitle}
								onInput={(e) => setCreateTitle((e.target as HTMLInputElement).value)}
								placeholder={t("issues.create.titlePlaceholder")}
								required
								// CD-294 follow-up (deliberately NOT changed here): on iOS this opens
								// the keyboard the instant the modal mounts, shrinking the visual
								// viewport before the user has seen the form. Gating it to
								// non-touch/desktop is a UX behaviour change and needs a human call.
								autoFocus
								class="w-full font-normal normal-case tracking-normal mt-[0.3rem]"
							/>
						</Field>
					</div>

					{/* A Field without htmlFor captions with a span: a <label> here would forward every
						    click in the editor to its Bold button (PROJ-566). */}
					<Field label={t("issues.field.description")}>
						<MarkdownEditor
							value={createBody}
							onChange={setCreateBody}
							minHeight="160px"
							ariaLabel={t("issues.field.description")}
						/>
					</Field>

					<CreateIssueModalFields {...props} />
				</div>

				{/* Stays inside the <form> so the submit button still submits it. */}
				<div
					class={[
						"shrink-0 sticky bottom-0 flex gap-2 border-t border-border bg-bg px-6 pt-4",
						"pb-[max(1rem,env(safe-area-inset-bottom))]",
					].join(" ")}
				>
					<Button
						type="submit"
						variant="primary"
						disabled={submittingCreate || !createTitle.trim() || !createProjectId}
					>
						{submittingCreate ? t("issues.create.creating") : t("issues.create.submit")}
					</Button>
					<Button type="button" variant="outline" onClick={() => setShowCreateModal(false)}>
						{t("common.cancel")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
