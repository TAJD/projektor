import type { Dispatch, StateUpdater } from "preact/hooks";
import { useCallback } from "preact/hooks";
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
	return def ? `Default (${def.name})` : "Default";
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
				<Field label="Project" class="mb-0">
					<Select
						ariaLabel="Select project"
						value={createProjectId}
						onChange={setCreateProjectId}
						options={projects.map((p) => ({ value: p.id, label: p.name }))}
					/>
				</Field>
			)}

			<Field label="Priority">
				{/* biome-ignore lint/a11y/noLabelWithoutControl: Select uses ariaLabel for accessibility */}

				<Select
					ariaLabel="Select priority"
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
				<Field label="Type">
					{/* biome-ignore lint/a11y/noLabelWithoutControl: Select uses ariaLabel for accessibility */}

					<Select
						ariaLabel="Select type"
						value={createTypeId}
						onChange={setCreateTypeId}
						options={[
							{ value: "", label: "No type" },
							...taskTypes.map((t) => ({ value: t.id, label: t.name })),
						]}
					/>
				</Field>
			)}

			{statuses.length > 0 && (
				<Field label="Status">
					{/* biome-ignore lint/a11y/noLabelWithoutControl: Select uses ariaLabel for accessibility */}

					<Select
						ariaLabel="Select status"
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
				<Field label="Assignees">
					{/* biome-ignore lint/a11y/noLabelWithoutControl: MultiSelect uses ariaLabel for accessibility */}

					<MultiSelect
						ariaLabel="Select assignees"
						values={createAssigneeIds}
						onChange={setCreateAssigneeIds}
						options={members.map((m) => ({ value: m.id, label: m.name ?? m.email }))}
					/>
				</Field>
			)}

			{sprints.length > 0 && (
				<Field label="Sprint">
					{/* biome-ignore lint/a11y/noLabelWithoutControl: Select uses ariaLabel for accessibility */}

					<Select
						ariaLabel="Select sprint"
						value={createSprintId}
						onChange={setCreateSprintId}
						options={[
							{ value: "", label: "No sprint" },
							...sprints.map((s) => ({ value: s.id, label: s.name })),
						]}
					/>
				</Field>
			)}

			{createProjectId && (
				<Field label="Tags" class="basis-full min-w-0">
					{/* biome-ignore lint/a11y/noLabelWithoutControl: TagPicker uses ariaLabel for accessibility */}

					<TagPicker
						ariaLabel="Tags"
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
			ariaLabel="Create new issue"
			// CD-294: dvh, not vh — iOS never shrinks vh for the keyboard, which pushed the
			// action row below the fold. On phones this is a full-height sheet.
			panelClass={[
				"bg-bg border border-border rounded-lg w-full max-w-[660px] max-h-[80dvh] mx-4",
				"flex flex-col overflow-hidden",
				"max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:rounded-none max-sm:mx-0",
			].join(" ")}
		>
			<h2 class="shrink-0 px-6 pt-6 pb-4 text-lg font-bold text-text-base">New issue</h2>

			<form onSubmit={submitCreate} class="flex flex-col flex-1 min-h-0">
				<div class="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6">
					{createError && <FormError class="mb-3">{createError}</FormError>}

					<div class="mb-[0.875rem]">
						<Field label="Title" htmlFor="create-issue-title" required class="mb-0">
							<Input
								id="create-issue-title"
								type="text"
								value={createTitle}
								onInput={(e) => setCreateTitle((e.target as HTMLInputElement).value)}
								placeholder="Issue title"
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

					<div class="mb-[0.875rem]">
						{/* PROJ-566: a caption sibling, NOT a wrapper. A <label> with no `for` forwards
						    clicks on its non-interactive descendants to its first labelable control —
						    here the editor toolbar's Bold button — so every tap in the editor body ran
						    Bold. The editor names itself via ariaLabel instead. */}
						{/* biome-ignore lint/a11y/noLabelWithoutControl: caption for MarkdownEditor, which has no associable control */}
						<label class="block text-ui font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]">
							Description
						</label>
						<MarkdownEditor
							value={createBody}
							onChange={setCreateBody}
							minHeight="160px"
							ariaLabel="Description"
						/>
					</div>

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
						{submittingCreate ? "Creating…" : "Create issue"}
					</Button>
					<Button type="button" variant="outline" onClick={() => setShowCreateModal(false)}>
						Cancel
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
