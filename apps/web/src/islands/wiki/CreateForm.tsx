import { useEffect, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../../i18n";
import { slugify } from "../../lib/slugify";
import { apiFetch } from "../../utils/api-client";
import MarkdownEditor from "../LazyMarkdownEditor";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { FormError } from "../ui/FormError";
import { Input } from "../ui/Input";
import type { SelectOption } from "../ui/Select";
import Select from "../ui/Select";
import type { TemplateOption } from "./types";
import { wikiScopeParams } from "./useTreeSearchFilters";

// PROJ-491 (R9): fetched once for the create-form's template picker.
export function useWikiTemplates(
	workspaceSlug: string | undefined,
	enabled: boolean,
	projectId: string
) {
	const [templates, setTemplates] = useState<TemplateOption[]>([]);

	useEffect(() => {
		if (!enabled || !projectId) return;
		apiFetch<TemplateOption[]>(`/api/wiki/templates?${wikiScopeParams(projectId)}`, {
			workspaceSlug,
		})
			.then((list) => setTemplates(Array.isArray(list) ? list : []))
			.catch(() => {});
	}, [workspaceSlug, enabled, projectId]);

	return templates;
}

export function CreatePageForm({
	parentTitle,
	title,
	slug,
	content,
	error,
	saving,
	templates,
	templateSlug,
	onTitleChange,
	onSlugChange,
	onContentChange,
	onTemplateChange,
	onSubmit,
	onCancel,
}: {
	parentTitle: string | null;
	title: string;
	slug: string;
	content: string;
	error: UiError | null;
	saving: boolean;
	templates: TemplateOption[];
	templateSlug: string;
	onTitleChange: (value: string) => void;
	onSlugChange: (value: string) => void;
	onContentChange: (value: string) => void;
	onTemplateChange: (value: string) => void;
	onSubmit: () => void;
	onCancel: () => void;
}) {
	const templateOptions: SelectOption[] = [
		{ value: "", label: t("wiki.noTemplate") },
		...templates.map((template) => ({ value: template.slug, label: template.title })),
	];
	const selectedTemplate = templates.find((template) => template.slug === templateSlug) ?? null;

	return (
		<div>
			<h2 class="section-title mb-6">
				{parentTitle ? t("wiki.newChildPage", { parent: parentTitle }) : t("wiki.newPage")}
			</h2>
			{error && <FormError class="mb-3">{renderUiError(error)}</FormError>}
			<Field label={t("wiki.field.title")} htmlFor="create-title" required class="mb-4">
				<Input
					id="create-title"
					type="text"
					value={title}
					onInput={(e) => onTitleChange((e.target as HTMLInputElement).value)}
					placeholder={t("wiki.pageTitle")}
					class="w-full text-base"
				/>
			</Field>
			<Field label={t("wiki.field.slug")} htmlFor="create-slug" class="mb-4">
				<Input
					id="create-slug"
					type="text"
					value={slug}
					onInput={(e) => onSlugChange((e.target as HTMLInputElement).value)}
					placeholder={t("wiki.slugPlaceholder")}
					class="w-full font-mono"
				/>
			</Field>
			{templates.length > 0 && (
				<div class="mb-4">
					<p class="m-0 mb-1 font-medium text-sm text-text-base">{t("wiki.template")}</p>
					<Select
						value={templateSlug}
						options={templateOptions}
						ariaLabel={t("wiki.seedFromTemplate")}
						onChange={onTemplateChange}
					/>
				</div>
			)}
			<div class="mb-5">
				{selectedTemplate ? (
					<p class="text-sm text-text-muted">
						{t("wiki.templateSeedNote", { title: selectedTemplate.title })}
					</p>
				) : (
					<Field label={t("wiki.field.content")}>
						<MarkdownEditor value={content} onChange={onContentChange} minHeight="280px" />
					</Field>
				)}
			</div>
			<div class="flex gap-2">
				<Button variant="primary" onClick={onSubmit} disabled={saving}>
					{saving ? t("wiki.creating") : t("wiki.createPage")}
				</Button>
				<Button variant="outline" onClick={onCancel} disabled={saving}>
					{t("common.cancel")}
				</Button>
			</div>
		</div>
	);
}

export interface CreateFormProps {
	parentTitle: string | null;
	title: string;
	slug: string;
	content: string;
	error: UiError | null;
	saving: boolean;
	templates: TemplateOption[];
	templateSlug: string;
	onTitleChange: (value: string) => void;
	onSlugChange: (value: string) => void;
	onContentChange: (value: string) => void;
	onTemplateChange: (value: string) => void;
	onSubmit: () => void;
	onCancel: () => void;
}

export function useCreatePageForm(
	workspaceSlug: string | undefined,
	projectId: string,
	fetchTree: () => Promise<void>
) {
	const [creating, setCreating] = useState(false);
	const [createTitle, setCreateTitle] = useState("");
	const [createSlug, setCreateSlug] = useState("");
	const [createContent, setCreateContent] = useState("");
	const [createParentId, setCreateParentId] = useState<string | null>(null);
	const [createError, setCreateError] = useState<UiError | null>(null);
	const [createSaving, setCreateSaving] = useState(false);
	const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
	// PROJ-491 (R9): "" means no template selected — content is edited freely. Selecting a
	// template seeds content from create_wiki_page's templateSlug (server-side, mutually
	// exclusive with content) rather than duplicating the strip-template-flag logic here.
	const [createTemplateSlug, setCreateTemplateSlug] = useState("");

	useEffect(() => {
		const prefilledTitle = new URLSearchParams(window.location.search).get("createTitle");
		if (prefilledTitle) {
			setCreating(true);
			setCreateTitle(prefilledTitle);
			setCreateSlug(slugify(prefilledTitle));
		}
	}, []);

	function startCreate(parentId: string | null = null) {
		setCreating(true);
		setCreateTitle("");
		setCreateSlug("");
		setCreateContent("");
		setCreateParentId(parentId);
		setCreateError(null);
		setSlugManuallyEdited(false);
		setCreateTemplateSlug("");
	}

	function cancelCreate() {
		setCreating(false);
		setCreateError(null);
	}

	function onCreateTitleChange(v: string) {
		setCreateTitle(v);
		if (!slugManuallyEdited) setCreateSlug(slugify(v));
	}

	function onCreateSlugChange(v: string) {
		setCreateSlug(v);
		setSlugManuallyEdited(true);
	}

	function onCreateTemplateChange(v: string) {
		setCreateTemplateSlug(v);
		if (v) setCreateContent("");
	}

	async function submitCreate(): Promise<string | undefined> {
		if (!createTitle.trim()) {
			setCreateError(messageRef("wiki.titleRequired"));
			return;
		}
		if (!projectId) {
			setCreateError(messageRef("wiki.chooseProjectFirst"));
			return;
		}
		const finalSlug = createSlug.trim() || slugify(createTitle);
		setCreateSaving(true);
		setCreateError(null);
		try {
			const created = await apiFetch<{ id: string; slug: string }>("/api/wiki", {
				method: "POST",
				workspaceSlug,
				body: {
					title: createTitle.trim(),
					...(finalSlug ? { slug: finalSlug } : {}),
					...(createTemplateSlug
						? { templateSlug: createTemplateSlug }
						: { content: createContent }),
					projectId,
					...(createParentId ? { parentId: createParentId } : {}),
				},
			});
			await fetchTree();
			return created.slug;
		} catch (e) {
			setCreateError(messageRef("wiki.createFailed", { error: String(e) }));
		} finally {
			setCreateSaving(false);
		}
	}

	return {
		creating,
		setCreating,
		createTitle,
		createSlug,
		createContent,
		setCreateContent,
		createParentId,
		createError,
		createSaving,
		createTemplateSlug,
		startCreate,
		cancelCreate,
		onCreateTitleChange,
		onCreateSlugChange,
		onCreateTemplateChange,
		submitCreate,
	};
}

export function buildCreateFormProps(
	create: Readonly<{
		createParentTitle: string | null;
		createTitle: string;
		createSlug: string;
		createContent: string;
		createError: UiError | null;
		createSaving: boolean;
		templates: TemplateOption[];
		createTemplateSlug: string;
		onCreateTitleChange: (v: string) => void;
		onCreateSlugChange: (v: string) => void;
		setCreateContent: (v: string) => void;
		onCreateTemplateChange: (v: string) => void;
		submitCreate: () => void;
		cancelCreate: () => void;
	}>
): CreateFormProps {
	return {
		parentTitle: create.createParentTitle,
		title: create.createTitle,
		slug: create.createSlug,
		content: create.createContent,
		error: create.createError,
		saving: create.createSaving,
		templates: create.templates,
		templateSlug: create.createTemplateSlug,
		onTitleChange: create.onCreateTitleChange,
		onSlugChange: create.onCreateSlugChange,
		onContentChange: create.setCreateContent,
		onTemplateChange: create.onCreateTemplateChange,
		onSubmit: create.submitCreate,
		onCancel: create.cancelCreate,
	};
}
