import { useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { formatIssueRef } from "../lib/issue-ref";
import { issueUrl } from "../utils/issue-url";
import { fetchAllIssues } from "../utils/paginate";
import type { Issue } from "./board-utils";
import {
	getStoryPoints,
	priorityBadge,
	spBadge,
	statusBadge,
} from "./issue-list/issue-render-helpers";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";
import { Switch } from "./ui/Switch";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./ui/Table";
import { TagChips } from "./ui/TagChips";

interface Props {
	workspaceSlug?: string;
}

const OPEN_CATEGORIES = new Set(["todo", "in_progress", "in_review"]);

function isVisible(issue: Issue, includeDone: boolean): boolean {
	return includeDone ? true : OPEN_CATEGORIES.has(issue.status_category ?? "");
}

interface ProjectGroup {
	name: string;
	issues: Issue[];
}

function groupIssuesByProject(visible: readonly Issue[]): {
	order: string[];
	byProject: Map<string, ProjectGroup>;
} {
	const order: string[] = [];
	const byProject = new Map<string, ProjectGroup>();
	for (const issue of visible) {
		const key = issue.project_key ?? "__none__";
		const name = issue.project_name ?? issue.project_key ?? t("projects.noProject");
		let group = byProject.get(key);
		if (!group) {
			group = { name, issues: [] };
			byProject.set(key, group);
			order.push(key);
		}
		group.issues.push(issue);
	}
	return { order, byProject };
}

function ProjectIssuesSection({ name, issues }: { name: string; issues: Issue[] }) {
	return (
		<section>
			<h2 class="section-title mb-2 pb-1 border-b border-border">{name}</h2>

			{/* Desktop table */}
			<div class="overflow-x-auto max-sm:hidden">
				<Table>
					<TableHead>
						<TableRow class="bg-surface">
							<TableHeaderCell>#</TableHeaderCell>
							<TableHeaderCell class="w-full">{t("projects.field.title")}</TableHeaderCell>
							<TableHeaderCell>{t("projects.field.priority")}</TableHeaderCell>
							<TableHeaderCell>{t("projects.field.status")}</TableHeaderCell>
						</TableRow>
					</TableHead>
					<TableBody>
						{issues.map((issue) => {
							const pts = getStoryPoints(issue);
							return (
								<TableRow key={issue.id} class="border-b border-border">
									<TableCell class="whitespace-nowrap">
										<a
											href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
											class="text-text-muted font-mono text-ui no-underline hover:underline focus:underline"
										>
											{formatIssueRef(issue.project_key, issue.number)}
										</a>
									</TableCell>
									<TableCell class="text-text-base">
										<a
											href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
											class="text-text-base no-underline hover:underline focus:underline"
										>
											{issue.title}
										</a>
										<TagChips tags={issue.tags} class="mt-1" />
									</TableCell>
									<TableCell class="whitespace-nowrap">
										<div class="flex items-center gap-[0.375rem]">
											{priorityBadge(issue)}
											{pts && spBadge(pts)}
										</div>
									</TableCell>
									<TableCell class="whitespace-nowrap">{statusBadge(issue)}</TableCell>
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</div>

			{/* Mobile cards */}
			<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
				{issues.map((issue) => (
					<div key={issue.id} class="py-3 px-4 border border-border rounded-md bg-surface">
						<a
							href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
							class="inline-block font-mono text-ui text-text-muted no-underline hover:underline focus:underline mb-1"
						>
							{formatIssueRef(issue.project_key, issue.number)}
						</a>
						<a
							href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
							class="no-underline"
						>
							<div class="text-sm text-text-base font-medium mb-2">{issue.title}</div>
						</a>
						<TagChips tags={issue.tags} class="mb-2" />
						<div class="flex gap-[0.375rem] flex-wrap items-center">
							{priorityBadge(issue)}
							{statusBadge(issue)}
						</div>
					</div>
				))}
			</div>
		</section>
	);
}

export default function MyIssues({ workspaceSlug }: Props) {
	const [issues, setIssues] = useState<Issue[]>([]);
	const [loading, setLoading] = useState(true);
	const [hasLoaded, setHasLoaded] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [includeDone, setIncludeDone] = useState(false);

	useEffect(() => {
		let cancelled = false;
		(async () => {
			setLoading(true);
			setError(null);
			try {
				// PROJ-444: "me" resolves server-side to the calling user. Filter on the server so
				// hidden done/cancelled rows don't spend page slots.
				const items = await fetchAllIssues<Issue>(
					includeDone ? { assignee: "me" } : { assignee: "me", open: "true" },
					workspaceSlug
				);
				if (cancelled) return;
				setIssues(items);
				setHasLoaded(true);
			} catch (e) {
				if (cancelled) return;
				setError(String(e));
			} finally {
				if (!cancelled) setLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug, includeDone]);

	// Only the first load replaces the page; toggling "Include done" refetches in place so
	// the checkbox stays put.
	if (loading && !hasLoaded) return <Loading text={t("common.loading")} />;
	if (error) return <FormError>{t("projects.loadIssuesFailed", { error })}</FormError>;

	const visible = issues.filter((i) => isVisible(i, includeDone));
	const { order: projectOrder, byProject } = groupIssuesByProject(visible);
	const hasAny = visible.length > 0;

	return (
		<div>
			<div class="flex items-center gap-3 mb-5">
				<Switch checked={includeDone} onChange={setIncludeDone} label={t("projects.includeDone")} />
				<span class="text-sm text-text-muted">
					{t("shared.issueCount", { count: visible.length })}
				</span>
			</div>

			{!hasAny ? (
				<EmptyState
					title={t("projects.emptyTitle")}
					description={
						includeDone ? t("projects.emptyAssignedAll") : t("projects.emptyAssignedOpen")
					}
				/>
			) : (
				<div class="flex flex-col gap-8">
					{projectOrder.map((key) => {
						const group = byProject.get(key);
						if (!group) return null;
						return <ProjectIssuesSection key={key} name={group.name} issues={group.issues} />;
					})}
				</div>
			)}
		</div>
	);
}
