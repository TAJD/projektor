import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { t } from "../i18n";
import { ensureProjectResolved } from "../lib/project-context";
import { safeDecodeURIComponent } from "../lib/urls";
import { apiFetch } from "../utils/api-client";
import { readUrlProjectId } from "../utils/resolve-project-id";
import { useIsWorkspaceAdmin } from "../utils/workspace-role";
import FeedbackList from "./FeedbackList";
import FeedbackSourceSettings, { type FeedbackSource } from "./FeedbackSourceSettings";
import FeedbackSummary from "./FeedbackSummary";
import { Badge } from "./ui/Badge";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";
import { PageHeader } from "./ui/PageHeader";
import Select from "./ui/Select";

interface Props {
	workspaceSlug?: string;
	projectId?: string;
	sourceId?: string;
}

type TabId = "items" | "summary" | "settings";
const TABS: TabId[] = ["items", "summary", "settings"];
const TAB_LABELS: Record<TabId, string> = {
	get items() {
		return t("feedback.tab.items");
	},
	get summary() {
		return t("feedback.tab.summary");
	},
	get settings() {
		return t("feedback.tab.settings");
	},
};

const TAB_LIST = "flex gap-1 border-b border-border mb-4";
const tabBtnClass = (active: boolean) =>
	"px-4 py-2 text-ui font-semibold border-b-2 -mb-px bg-transparent cursor-pointer " +
	(active
		? "border-accent text-text-base"
		: "border-transparent text-text-muted hover:text-text-base");

function statusLabel(s: FeedbackSource): string {
	if (s.revokedAt !== null) return t("feedback.sourceStatus.revoked");
	return s.isActive ? t("feedback.sourceStatus.active") : t("feedback.sourceStatus.paused");
}

function FeedbackSourceHeader({
	source,
	sources,
	projectId,
}: {
	source: FeedbackSource;
	sources: FeedbackSource[];
	projectId: string;
}) {
	return (
		<div class="flex flex-wrap items-center justify-between gap-3 mb-4">
			<PageHeader
				title={source.name}
				keyBadge={
					<Badge class="font-medium bg-surface border border-border text-text-muted">
						{statusLabel(source)}
					</Badge>
				}
			/>
			{sources.length > 1 && (
				<Select
					ariaLabel={t("feedback.source.switchLabel")}
					value={source.id}
					onChange={(id) => {
						window.location.href = `/feedback/${id}${projectId ? `?projectId=${projectId}` : ""}`;
					}}
					options={sources.map((s) => ({ value: s.id, label: s.name }))}
				/>
			)}
		</div>
	);
}

function FeedbackTabPanels({
	tab,
	workspaceSlug,
	projectId,
	source,
	onSettingsChanged,
}: {
	tab: TabId;
	workspaceSlug?: string;
	projectId: string;
	source: FeedbackSource;
	onSettingsChanged: () => void;
}) {
	return (
		<>
			{tab === "items" && (
				<div role="tabpanel" id="feedback-tabpanel-items" aria-labelledby="feedback-tab-items">
					<FeedbackList workspaceSlug={workspaceSlug} projectId={projectId} sourceId={source.id} />
				</div>
			)}
			{tab === "summary" && (
				<div role="tabpanel" id="feedback-tabpanel-summary" aria-labelledby="feedback-tab-summary">
					<FeedbackSummary
						workspaceSlug={workspaceSlug}
						projectId={projectId}
						sourceId={source.id}
					/>
				</div>
			)}
			{tab === "settings" && (
				<div
					role="tabpanel"
					id="feedback-tabpanel-settings"
					aria-labelledby="feedback-tab-settings"
				>
					<FeedbackSourceSettings
						source={source}
						projectId={projectId}
						workspaceSlug={workspaceSlug}
						onChanged={onSettingsChanged}
					/>
				</div>
			)}
		</>
	);
}

function FeedbackTabBar({
	tabs,
	tab,
	tabRefs,
	onTabKeyDown,
	onTabClick,
}: {
	tabs: TabId[];
	tab: TabId;
	tabRefs: { current: Partial<Record<TabId, HTMLButtonElement | null>> };
	onTabKeyDown: (e: KeyboardEvent) => void;
	onTabClick: (id: TabId) => void;
}) {
	return (
		<div
			role="tablist"
			aria-label={t("feedback.source.tabsAriaLabel")}
			class={TAB_LIST}
			onKeyDown={onTabKeyDown}
		>
			{tabs.map((id) => (
				<button
					key={id}
					ref={(el) => {
						tabRefs.current[id] = el;
					}}
					type="button"
					role="tab"
					id={`feedback-tab-${id}`}
					aria-selected={tab === id}
					aria-controls={`feedback-tabpanel-${id}`}
					tabIndex={tab === id ? 0 : -1}
					class={tabBtnClass(tab === id)}
					onClick={() => onTabClick(id)}
				>
					{TAB_LABELS[id]}
				</button>
			))}
		</div>
	);
}

export default function FeedbackSourceDetail({
	workspaceSlug,
	projectId: projectIdProp,
	sourceId: sourceIdProp,
}: Props) {
	// Static output can't serve the dynamic /feedback/[sourceId] route directly, so
	// FeedbackSourceDetail is also rendered by the static /feedback/view?sourceId= page (mirrors
	// /issues/view.astro). Named "sourceId", not "id", because this page also renders ProjectNav,
	// which reads ?id= as a *project* id — ?id= here would collide with it.
	// Resolve sourceId from ?sourceId= first, then from the pretty-URL pathname.
	const [sourceId, setSourceId] = useState(sourceIdProp ?? "");
	const [loading, setLoading] = useState(true);
	useEffect(() => {
		if (sourceIdProp) return;
		const fromUrl = new URLSearchParams(window.location.search).get("sourceId");
		if (fromUrl) {
			setSourceId(fromUrl);
			return;
		}
		const m = window.location.pathname.match(/^\/feedback\/([^/]+)/);
		if (m) {
			const decoded = safeDecodeURIComponent(m[1]);
			if (decoded) return setSourceId(decoded);
		}
		setLoading(false);
	}, [sourceIdProp]);

	const [projectId, setProjectId] = useState(projectIdProp ?? "");
	const [fetchError, setFetchError] = useState<string | null>(null);

	useEffect(() => {
		if (projectIdProp || !sourceId) return;
		let cancelled = false;
		apiFetch<{ projectId: string }>(`/api/feedback-sources/${sourceId}`, { workspaceSlug })
			.then((r) => {
				if (cancelled) return;
				setProjectId(r.projectId);
				if (!readUrlProjectId()) ensureProjectResolved(workspaceSlug, r.projectId);
			})
			.catch((e) => {
				if (!cancelled) {
					setFetchError(String(e));
					setLoading(false);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [projectIdProp, sourceId, workspaceSlug]);

	const [sources, setSources] = useState<FeedbackSource[]>([]);
	const [tab, setTab] = useState<TabId>("items");
	const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

	const fetchSources = useCallback(
		async (opts?: Readonly<{ background?: boolean }>) => {
			if (!projectId) return;
			if (!opts?.background) setLoading(true);
			setFetchError(null);
			try {
				const data = await apiFetch<FeedbackSource[]>(
					`/api/projects/${projectId}/feedback-sources`,
					{ workspaceSlug }
				);
				setSources(Array.isArray(data) ? data : []);
			} catch (e) {
				setFetchError(String(e));
			} finally {
				if (!opts?.background) setLoading(false);
			}
		},
		[projectId, workspaceSlug]
	);

	useEffect(() => {
		if (!projectId) return;
		fetchSources();
	}, [projectId, fetchSources]);

	const isAdmin = useIsWorkspaceAdmin(workspaceSlug);
	const tabs = isAdmin ? TABS : TABS.filter((t) => t !== "settings");
	const activeTab = tabs.includes(tab) ? tab : "items";

	function focusTab(id: TabId) {
		tabRefs.current[id]?.focus();
	}

	function onTabKeyDown(e: KeyboardEvent) {
		const idx = tabs.indexOf(activeTab);
		let nextId: TabId | null = null;
		if (e.key === "ArrowRight") nextId = tabs[(idx + 1) % tabs.length];
		else if (e.key === "ArrowLeft") nextId = tabs[(idx - 1 + tabs.length) % tabs.length];
		else if (e.key === "Home") nextId = tabs[0];
		else if (e.key === "End") nextId = tabs[tabs.length - 1];
		if (!nextId) return;
		e.preventDefault();
		setTab(nextId);
		focusTab(nextId);
	}

	if (loading) return <Loading text={t("feedback.source.loading")} />;
	if (fetchError) {
		return <FormError>{fetchError}</FormError>;
	}

	const source = sources.find((s) => s.id === sourceId);
	if (!source) {
		return (
			<div class="p-6 text-center text-text-muted bg-surface rounded-lg border border-border">
				{t("feedback.source.notFound")}
			</div>
		);
	}

	return (
		<div>
			<FeedbackSourceHeader source={source} sources={sources} projectId={projectId} />

			<FeedbackTabBar
				tabs={tabs}
				tab={activeTab}
				tabRefs={tabRefs}
				onTabKeyDown={onTabKeyDown}
				onTabClick={setTab}
			/>

			<FeedbackTabPanels
				tab={activeTab}
				workspaceSlug={workspaceSlug}
				projectId={projectId}
				source={source}
				onSettingsChanged={() => fetchSources({ background: true })}
			/>
		</div>
	);
}
