import type { RefObject } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { setDocumentTitle, t } from "../i18n";
import { formatIssueRef } from "../lib/issue-ref";
import { matchesIssueUpdate, suppressLiveEcho } from "../lib/live";
import { currentProject, URL_CANONICALISED } from "../lib/project-context";
import { foldTagName, type ProjectTag, useProjectTags } from "../lib/project-tags";
import { useLive, useLiveBurst } from "../lib/use-live";
import { ApiError, apiFetch } from "../utils/api-client";
import { draftKey, loadDraft } from "../utils/drafts";
import { claimPrefetchedIssue } from "../utils/issue-prefetch";
import { issueUrl } from "../utils/issue-url";
import { fetchAllIssues } from "../utils/paginate";
import { previousPage } from "../utils/previous-page";
import { PUBLIC_VIEWER_EMAIL } from "../utils/public-viewer";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { issueAssignees } from "./board-utils";
import {
	AttachmentsSection,
	BodySection,
	ChildIssuesSection,
	CommentsSection,
	DeleteIssueButton,
	ParentBadge,
	RefChip,
	RelationsSection,
	SidebarPanel,
	TitleSection,
} from "./IssueDetailParts";
import { IssueFeedbackSection } from "./IssueFeedbackSection";
import type {
	Attachment,
	Comment,
	IssueData,
	IssueLink,
	IssueTagRef,
	Member,
	SprintOption,
	TaskStatus,
	TaskType,
} from "./issue-detail-helpers";
import { PublicShareLink } from "./PublicShareLink";
import { Badge } from "./ui/Badge";
import { FormError } from "./ui/FormError";
import { ArrowLeftIcon, ExclamationTriangleIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";

interface Props {
	issueId?: string;
	issueNumber?: number;
	projectSlug?: string;
	workspaceSlug?: string;
}

function useResolvedIssueId(
	issueIdProp: string | undefined,
	issueNumber: number | undefined,
	projectSlug: string | undefined,
	workspaceSlug: string | undefined
) {
	const [issueId, setIssueId] = useState(issueIdProp ?? "");
	// Whatever identifier this page was reached by — a ref ("PROJ-42") from the pretty
	// URL, or a UUID from ?id= / props. PROJ-438: the reads that accept either (the
	// issue, its comments, its links) key off this instead of `issueId`, so they no
	// longer queue behind the ref→UUID resolve. It is set once and never swapped for
	// the UUID afterwards, which is what stops them all firing a second time.
	const [readKey, setReadKey] = useState(issueIdProp ?? "");
	const [resolveError, setResolveError] = useState<string | null>(null);
	// PROJ-431: /api/issues/KEY-N returns the *whole* issue, byte-identical to
	// /api/issues/{uuid}. Keeping only `.id` and letting useIssueCore refetch by UUID
	// put a second serial round trip in front of first paint — ~1.3s on mobile, on the
	// canonical URL form. Hand the payload on as seed state instead.
	const [resolvedIssue, setResolvedIssue] = useState<IssueData | null>(null);
	// Whether an id is still being worked out. Without it the component's "no issue ID
	// provided" branch renders for the whole resolve round trip — a ~1.3s error flash on
	// mobile, on the canonical pretty URL. It can't be derived during render: the island
	// is prerendered at build time, so `window` is only safe to touch from an effect.
	const [resolving, setResolving] = useState(!issueIdProp);

	useEffect(() => {
		if (issueIdProp) return;

		const fromQuery = new URLSearchParams(window.location.search).get("id");
		if (fromQuery) {
			setIssueId(fromQuery);
			setReadKey(fromQuery);
			setResolving(false);
			return;
		}

		// Either handed in as props, or — when this page is served as the fallback for a
		// pretty-URL route (/projects/KEY/issues/N/title) — parsed back off the pathname.
		const pretty = window.location.pathname.match(/^\/projects\/([^/]+)\/issues\/(\d+)\//);
		const ref =
			projectSlug && issueNumber !== undefined
				? `${projectSlug}-${issueNumber}`
				: pretty
					? `${pretty[1]}-${pretty[2]}`
					: null;
		if (!ref) {
			setResolving(false);
			return;
		}
		setReadKey(ref);

		loadIssue(ref, workspaceSlug)
			.then((data) => {
				setResolvedIssue(data);
				setIssueId(data.id);
			})
			.catch((e) => setResolveError(String(e)))
			.finally(() => setResolving(false));
	}, [issueIdProp, projectSlug, issueNumber, workspaceSlug]);

	return { issueId, readKey, resolveError, resolvedIssue, resolving };
}

/**
 * The issue, from the inline prefetch if that beat us to it (PROJ-438) or over the
 * network if not. A prefetch that missed — expired session, offline, a 404 — is not
 * treated as a failure: it just falls through to `apiFetch`, which is where 401
 * re-authentication and offline reporting live.
 */
async function loadIssue(ref: string, workspaceSlug: string | undefined): Promise<IssueData> {
	const prefetched = claimPrefetchedIssue<IssueData>(ref);
	if (prefetched) {
		try {
			return await prefetched;
		} catch {
			// fall through
		}
	}
	return apiFetch<IssueData>(`/api/issues/${ref}`, { workspaceSlug });
}

/**
 * Where the "back to list" breadcrumb (and the post-delete redirect) goes.
 * The list the issue was opened from is the referrer — but only a
 * same-origin *list* page counts. Two traps the old check fell into:
 *
 * - It required a query string, so the bare All Projects list (/issues,
 *   no query) was rejected as a referrer. The breadcrumb then fell back to
 *   the issue's own project list (/issues?project=VODAFONE for a Vodafone
 *   issue) — so opening an issue from All Projects and going back landed
 *   on that project instead of All Projects. Scoped lists carry
 *   ?project=…, so they worked, which is why the wrong destination only
 *   showed up sometimes.
 * - /issues/view is the issue detail route itself, not a list: a referrer
 *   there means the user came from another issue, not from a list, so it
 *   must not be treated as a "came from" list either.
 *
 * With no usable referrer (direct entry, suppressed referrer) the caller
 * falls back to the issue's own project list — the only target the issue
 * itself determines. That fallback never consults last-visited state.
 */
function useBackHref() {
	const [backHref, setBackHref] = useState<string | null>(null);

	useEffect(() => {
		try {
			const ref = previousPage() ?? document.referrer;
			if (!ref) return;
			const url = new URL(ref);
			if (url.origin !== window.location.origin) return;
			const path = url.pathname.replace(/\/+$/, "") || "/";
			if (path === "/issues" || path === "/epics") {
				setBackHref(path + url.search);
			}
		} catch {
			// ignore — invalid referrer
		}
	}, []);

	return backHref;
}

/**
 * The issue's project's sprints, for the sidebar Sprint selector. Same source
 * as the issue list's sprint filter (GET /api/sprints?projectId=…). A failed
 * fetch leaves the list empty and the field a dash, never an error.
 */
function useIssueSprints(issue: IssueData | null, workspaceSlug: string | undefined) {
	const [sprints, setSprints] = useState<SprintOption[]>([]);
	const projectId = issue?.project_id ?? null;

	useEffect(() => {
		if (!projectId) {
			setSprints([]);
			return;
		}
		let cancelled = false;
		(async () => {
			try {
				const data = await apiFetch<{ items: SprintOption[] }>(
					`/api/sprints?projectId=${encodeURIComponent(projectId)}`,
					{ workspaceSlug }
				);
				if (!cancelled && Array.isArray(data?.items)) setSprints(data.items);
			} catch {
				// non-fatal — the Sprint field simply stays a dash
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [projectId, workspaceSlug]);

	return sprints;
}

function useIssueLinks(readKey: string, workspaceSlug: string | undefined) {
	const [links, setLinks] = useState<IssueLink[]>([]);
	const [fetchingLinks, setFetchingLinks] = useState(false);

	const fetchLinks = useCallback(async () => {
		if (!readKey) return;
		setFetchingLinks(true);
		try {
			const data = await apiFetch<IssueLink[]>(`/api/issues/${readKey}/links`, { workspaceSlug });
			setLinks(Array.isArray(data) ? data : []);
		} catch {
			// non-fatal
		} finally {
			setFetchingLinks(false);
		}
	}, [readKey, workspaceSlug]);

	return { links, fetchingLinks, fetchLinks };
}

function useIssueAttachments(issueId: string, workspaceSlug: string | undefined) {
	const [attachments, setAttachments] = useState<Attachment[]>([]);

	const fetchAttachments = useCallback(async () => {
		if (!issueId) return;
		try {
			const qs = new URLSearchParams({ entityType: "issue", entityId: issueId });
			const data = await apiFetch<Attachment[]>(`/api/files?${qs}`, { workspaceSlug });
			setAttachments(Array.isArray(data) ? data : []);
		} catch {
			// non-fatal
		}
	}, [issueId, workspaceSlug]);

	return { attachments, fetchAttachments };
}

function useEpicRelations(issue: IssueData | null, workspaceSlug: string | undefined) {
	const [parentEpic, setParentEpic] = useState<IssueData | null>(null);
	const [childIssues, setChildIssues] = useState<IssueData[]>([]);

	useEffect(() => {
		if (!issue) return;

		// Silently update address bar to canonical pretty URL when arriving via UUID fallback
		if (issue.project_key) {
			const canonical = issueUrl(issue.project_key, issue.number, issue.title, issue.id);
			history.replaceState(history.state, "", canonical);
			window.dispatchEvent(new Event(URL_CANONICALISED));
			setDocumentTitle("pages.issueTitle", {
				ref: formatIssueRef(issue.project_key, issue.number),
				title: issue.title,
			});
		}

		// Publish the issue's own project to the shared store so the page
		// header (ProjectNav) shows this issue's project: on the
		// /issues/view?id=… entry the URL carries no project key until the
		// canonicalisation above rewrites it, and ProjectNav deliberately
		// does not resolve from the sticky last-visited project there.
		// Only id/key/name are known here (no slug/colour); ProjectNav
		// upgrades to the full summary once the canonical URL gives it the
		// path key. Never overwrite a summary for the same project.
		if (issue.project_id && issue.project_key) {
			if (!currentProject.value || currentProject.value.id !== issue.project_id) {
				currentProject.value = {
					id: issue.project_id,
					key: issue.project_key,
					name: issue.project_name ?? issue.project_key,
					slug: null,
					color: null,
				};
			}
		}

		// Fetch parent issue (any type — not just epics)
		if (issue.parent_id) {
			apiFetch<IssueData>(`/api/issues/${issue.parent_id}`, { workspaceSlug })
				.then((parent) => setParentEpic(parent ?? null))
				.catch(() => {});
		} else {
			setParentEpic(null);
		}

		// Fetch child issues if this issue is an epic
		if (issue.type_key === "epic") {
			const qs = new URLSearchParams({ parentId: issue.id });
			if (workspaceSlug) qs.set("workspace", workspaceSlug);
			fetchAllIssues<IssueData>(qs, workspaceSlug)
				.then((items) => {
					setChildIssues([...items].sort((a, b) => a.number - b.number));
				})
				.catch(() => {});
		} else {
			setChildIssues([]);
		}
	}, [issue, workspaceSlug]);

	return { parentEpic, childIssues };
}

interface UseIssueCoreOptions {
	issueId: string;
	readKey: string;
	workspaceSlug: string | undefined;
	fetchLinks: () => Promise<void>;
	fetchAttachments: () => Promise<void>;
	seedIssue: IssueData | null;
}

interface IssueReadState {
	inFlight: boolean;
	queued: boolean;
	queuedSilent: boolean;
	/** Bumped on deletion: older reads must not write the issue or clear the deleted state. */
	epoch: number;
	waiters: Array<(data: IssueData | null) => void>;
}

interface CommentReadState {
	inFlight: boolean;
	queued: boolean;
	epoch: number;
	waiters: Array<() => void>;
}

function useIssueCore({
	issueId,
	readKey,
	workspaceSlug,
	fetchLinks,
	fetchAttachments,
	seedIssue,
}: UseIssueCoreOptions) {
	const [issue, setIssue] = useState<IssueData | null>(seedIssue);
	const [comments, setComments] = useState<Comment[]>([]);
	const [statuses, setStatuses] = useState<TaskStatus[]>([]);
	const [taskTypes, setTaskTypes] = useState<TaskType[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [issueDeleted, setIssueDeleted] = useState(false);
	const [members, setMembers] = useState<Member[]>([]);
	const [currentUserId, setCurrentUserId] = useState<string | null>(null);
	const [isPublicViewer, setIsPublicViewer] = useState(false);
	// The live socket waits for /auth/me: a shared public viewer must never even attempt
	// the WebSocket handshake, and a prefetched/pretty-URL seed can render the issue
	// before the identity answer arrives.
	const [identityReady, setIdentityReady] = useState(false);
	const issueReadRef = useRef<IssueReadState>({
		inFlight: false,
		queued: false,
		queuedSilent: false,
		epoch: 0,
		waiters: [],
	});
	const commentReadRef = useRef<CommentReadState>({
		inFlight: false,
		queued: false,
		epoch: 0,
		waiters: [],
	});

	// The seed resolves asynchronously, so it can't just be the useState initial value.
	// Only ever fills the gap before the first real fetch lands — never clobbers fresher
	// data, or a local optimistic update made while that fetch was in flight.
	useEffect(() => {
		if (seedIssue) setIssue((prev) => prev ?? seedIssue);
	}, [seedIssue]);

	/**
	 * Deletion ends the write authority of reads that started earlier (a slow response
	 * must not bring the issue back or clear the deleted state) and drops any queued
	 * trailing read. Comments are hidden by the deleted state, so their reads are
	 * invalidated too.
	 */
	const markIssueDeleted = useCallback(() => {
		const read = issueReadRef.current;
		read.epoch += 1;
		read.queued = false;
		read.queuedSilent = false;
		const commentRead = commentReadRef.current;
		commentRead.epoch += 1;
		commentRead.queued = false;
		setIssueDeleted(true);
	}, []);

	// Like fetchIssue, but hands the authoritative payload back so the live-view path
	// can compare what changed while someone may be editing. Reads are serialized: a
	// request arriving while one is in flight is coalesced into exactly one follow-up
	// read after it completes. Letting both run concurrently would make api-client dedupe
	// them onto the same pending GET and the newer change would never be read.
	const fetchIssueData = useCallback(
		(options: { silent?: boolean } = {}): Promise<IssueData | null> => {
			const silent = options.silent === true;
			const read = issueReadRef.current;
			return new Promise<IssueData | null>((resolve) => {
				read.waiters.push(resolve);
				if (read.inFlight) {
					if (!read.queued) {
						read.queued = true;
						read.queuedSilent = silent;
					} else if (!silent) {
						read.queuedSilent = false;
					}
					return;
				}
				read.inFlight = true;
				read.queued = false;
				read.queuedSilent = false;
				void (async () => {
					let pendingSilent = silent;
					while (true) {
						const epoch = read.epoch;
						let data: IssueData | null = null;
						try {
							// loadIssue, not apiFetch: on the ?id=<uuid> form the inline script
							// prefetched under that same key, and this is the call that would
							// otherwise duplicate it. Claiming is single-use, so the
							// refresh-after-mutation callers still go to the network.
							const fetched = await loadIssue(issueId, workspaceSlug);
							if (epoch === read.epoch) {
								setIssue(fetched);
								// A successful read clears any error left by an earlier failed read.
								setError(null);
								setIssueDeleted(false);
								data = fetched;
							}
						} catch (e) {
							if (epoch === read.epoch) {
								if (pendingSilent) {
									// A background (live/reconnect) read must not replace the
									// rendered issue — and its drafts — with a full-page error. A
									// 404 is the one exception: show the explicit deleted state.
									if (e instanceof ApiError && e.status === 404) markIssueDeleted();
								} else {
									setError(String(e));
								}
							}
						}
						if (read.queued && epoch === read.epoch) {
							pendingSilent = read.queuedSilent;
							read.queued = false;
							read.queuedSilent = false;
							continue;
						}
						const waiters = read.waiters;
						read.waiters = [];
						read.inFlight = false;
						read.queued = false;
						read.queuedSilent = false;
						for (const finish of waiters) finish(data);
						return;
					}
				})();
			});
		},
		[issueId, workspaceSlug, markIssueDeleted]
	);

	const fetchIssue = useCallback(async () => {
		await fetchIssueData();
	}, [fetchIssueData]);

	const fetchComments = useCallback((): Promise<void> => {
		if (!readKey) return Promise.resolve();
		const read = commentReadRef.current;
		return new Promise<void>((resolve) => {
			read.waiters.push(resolve);
			if (read.inFlight) {
				read.queued = true;
				return;
			}
			read.inFlight = true;
			read.queued = false;
			void (async () => {
				while (true) {
					const epoch = read.epoch;
					try {
						const data = await apiFetch<Comment[]>(`/api/issues/${readKey}/comments`, {
							workspaceSlug,
						});
						if (epoch === read.epoch) setComments(Array.isArray(data) ? data : []);
					} catch {
						// non-fatal
					}
					if (read.queued && epoch === read.epoch) {
						read.queued = false;
						continue;
					}
					const waiters = read.waiters;
					read.waiters = [];
					read.inFlight = false;
					read.queued = false;
					for (const finish of waiters) finish();
					return;
				}
			})();
		});
	}, [readKey, workspaceSlug]);

	// PROJ-438: comments and links accept the same ref the URL carries, so they go out
	// on the identifier we already have rather than waiting a full round trip for the
	// UUID. `readKey` never changes once set, so this doesn't re-fire when it lands.
	useEffect(() => {
		if (!readKey) return;
		fetchComments();
		fetchLinks();
	}, [fetchComments, fetchLinks, readKey]);

	// Nothing here depends on which issue this is — no reason to sequence it behind
	// the resolve.
	useEffect(() => {
		// A workspace change starts a fresh identity read; keep live closed again until
		// the new /auth/me answer lands.
		setIdentityReady(false);
		(async () => {
			try {
				const data = await apiFetch<TaskStatus[]>("/api/task-statuses", { workspaceSlug });
				if (Array.isArray(data)) setStatuses(data);
			} catch {
				// non-fatal
			}
		})();
		(async () => {
			try {
				const data = await apiFetch<TaskType[]>("/api/task-types", { workspaceSlug });
				if (Array.isArray(data)) setTaskTypes(data);
			} catch {
				// non-fatal
			}
		})();
		(async () => {
			try {
				const data = await apiFetch<{ user: { id: string; email?: string } }>("/auth/me", {
					workspaceSlug,
				});
				setCurrentUserId(data.user.id);
				setIsPublicViewer(data.user.email === PUBLIC_VIEWER_EMAIL);
				setIdentityReady(true);
			} catch {
				// non-fatal — edit/delete buttons simply won't show. Identity stays unknown,
				// so the live socket stays closed (fail closed, never a viewer socket).
			}
		})();
		(async () => {
			const slug = resolveWorkspaceSlug(workspaceSlug);
			if (!slug) return;
			try {
				const data = await apiFetch<{ members: Member[] }>(`/api/workspaces/${slug}`, {
					workspaceSlug: slug,
				});
				if (Array.isArray(data?.members)) setMembers(data.members);
			} catch {
				// non-fatal — assignee field falls back to display-only
			}
		})();
	}, [workspaceSlug]);

	// PROJ-438: when the resolve seeded us, its response *is* the issue — the same 31
	// keys /api/issues/{uuid} would return. Fetching it again was a second copy of a
	// payload already in hand, 100ms behind the first. `fetchIssue` itself stays: the
	// mutation handlers call it directly to refresh after a write.
	useEffect(() => {
		if (!issueId) return;
		if (seedIssue?.id === issueId) {
			setLoading(false);
			return;
		}
		setLoading(true);
		setError(null);
		fetchIssue().finally(() => setLoading(false));
	}, [fetchIssue, issueId, seedIssue]);

	// Attachments render below the body, children and relations — well under the fold —
	// but were the slowest call in the mount fan-out at 249ms. Off the critical path
	// entirely: scheduled once the browser has nothing better to do.
	useEffect(() => {
		if (!issueId) return;
		const w = window as unknown as {
			requestIdleCallback?: (cb: () => void, o?: object) => number;
			cancelIdleCallback?: (h: number) => void;
		};
		if (w.requestIdleCallback) {
			const handle = w.requestIdleCallback(() => fetchAttachments(), { timeout: 2000 });
			return () => w.cancelIdleCallback?.(handle);
		}
		const t = setTimeout(fetchAttachments, 0);
		return () => clearTimeout(t);
	}, [fetchAttachments, issueId]);

	return {
		issue,
		setIssue,
		comments,
		statuses,
		taskTypes,
		loading,
		error,
		issueDeleted,
		markIssueDeleted,
		members,
		currentUserId,
		isPublicViewer,
		identityReady,
		fetchIssue,
		fetchIssueData,
		fetchComments,
	};
}

function useIssueMutations(
	args: Readonly<{
		issue: IssueData | null;
		setIssue: (updater: (prev: IssueData | null) => IssueData | null) => void;
		issueId: string;
		workspaceSlug: string | undefined;
		statuses: TaskStatus[];
		taskTypes: TaskType[];
		members: Member[];
		fetchIssue: () => Promise<void>;
	}>
) {
	const { issue, setIssue, issueId, workspaceSlug, statuses, taskTypes, members, fetchIssue } =
		args;
	const [updatingStatus, setUpdatingStatus] = useState(false);
	const [updatingPriority, setUpdatingPriority] = useState(false);
	const [updatingAssignee, setUpdatingAssignee] = useState(false);
	const assigneeSave = useRef<{ inFlight: boolean; pending: string[] | null }>({
		inFlight: false,
		pending: null,
	});
	const [updatingSprint, setUpdatingSprint] = useState(false);
	const [updatingType, setUpdatingType] = useState(false);
	const [typeChangeError, setTypeChangeError] = useState<string | null>(null);

	async function changeStatus(statusId: string) {
		if (!issue) return;
		const status = statuses.find((s) => s.id === statusId);
		if (!status) return;

		setIssue((prev) =>
			prev
				? {
						...prev,
						status_id: status.id,
						status_key: status.key,
						status_name: status.name,
						status_category: status.category,
					}
				: prev
		);

		setUpdatingStatus(true);
		const releaseEcho = suppressLiveEcho((event) =>
			matchesIssueUpdate(event, issueId, { statusId })
		);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				workspaceSlug,
				method: "PATCH",
				body: { statusId },
			});
		} catch {
			releaseEcho();
			await fetchIssue();
		} finally {
			setUpdatingStatus(false);
		}
	}

	async function changePriority(priority: string) {
		if (!issue) return;

		setIssue((prev) => (prev ? { ...prev, priority } : prev));

		setUpdatingPriority(true);
		const releaseEcho = suppressLiveEcho((event) =>
			matchesIssueUpdate(event, issueId, { priority })
		);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				workspaceSlug,
				method: "PATCH",
				body: { priority },
			});
		} catch {
			releaseEcho();
			await fetchIssue();
		} finally {
			setUpdatingPriority(false);
		}
	}

	async function changeType(typeId: string) {
		if (!issue) return;
		const type = taskTypes.find((t) => t.id === typeId);

		setIssue((prev) =>
			prev
				? {
						...prev,
						type_id: typeId || null,
						type_key: type?.key ?? null,
						type_name: type?.name ?? null,
					}
				: prev
		);

		setUpdatingType(true);
		setTypeChangeError(null);
		const releaseEcho = suppressLiveEcho((event) =>
			matchesIssueUpdate(event, issueId, { typeId: typeId || null })
		);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				workspaceSlug,
				method: "PATCH",
				body: { typeId: typeId || null },
			});
		} catch (e) {
			// PROJ-602: the optimistic swap above is wrong once the request is rejected
			// (e.g. demoting an epic that still has children) — fetchIssue() reverts the
			// dropdown, but silently, with no explanation for why it snapped back.
			releaseEcho();
			setTypeChangeError(e instanceof ApiError ? e.detail : String(e));
			await fetchIssue();
		} finally {
			setUpdatingType(false);
		}
	}

	async function changeAssignees(assigneeIds: string[]) {
		if (!issue) return;
		const previousNames = new Map(issueAssignees(issue).map((a) => [a.id, a.name]));
		const chosen = assigneeIds.map((id) => {
			const m = members.find((member) => member.id === id);
			return { id, name: m ? (m.name ?? m.email) : (previousNames.get(id) ?? null) };
		});

		setIssue((prev) =>
			prev
				? {
						...prev,
						assignee_id: chosen[0]?.id ?? null,
						assignee_name: chosen[0]?.name ?? null,
						assignees: chosen,
					}
				: prev
		);

		const save = assigneeSave.current;
		if (save.inFlight) {
			save.pending = assigneeIds;
			return;
		}
		save.inFlight = true;
		setUpdatingAssignee(true);
		let next: string[] | null = assigneeIds;
		while (next) {
			save.pending = null;
			const payload = { assigneeIds: next };
			const releaseEcho = suppressLiveEcho((event) => matchesIssueUpdate(event, issueId, payload));
			try {
				await apiFetch(`/api/issues/${issueId}`, {
					workspaceSlug,
					method: "PATCH",
					body: payload,
				});
			} catch {
				releaseEcho();
				await fetchIssue();
			}
			next = save.pending;
		}
		save.inFlight = false;
		setUpdatingAssignee(false);
	}

	async function changeSprint(sprintId: string) {
		if (!issue) return;

		setIssue((prev) => (prev ? { ...prev, sprint_id: sprintId || null } : prev));

		setUpdatingSprint(true);
		const releaseEcho = suppressLiveEcho((event) =>
			matchesIssueUpdate(event, issueId, { sprintId: sprintId || null })
		);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				workspaceSlug,
				method: "PATCH",
				body: { sprintId: sprintId || null },
			});
		} catch {
			releaseEcho();
			await fetchIssue();
		} finally {
			setUpdatingSprint(false);
		}
	}

	return {
		updatingStatus,
		updatingPriority,
		updatingAssignee,
		updatingSprint,
		updatingType,
		typeChangeError,
		changeStatus,
		changePriority,
		changeAssignees,
		changeSprint,
		changeType,
	};
}

function useIssueTags(
	args: Readonly<{
		issue: IssueData | null;
		setIssue: (updater: (prev: IssueData | null) => IssueData | null) => void;
		issueId: string;
		workspaceSlug: string | undefined;
		fetchIssue: () => Promise<void>;
	}>
) {
	const { issue, setIssue, issueId, workspaceSlug, fetchIssue } = args;
	const { tags: projectTags, reload: reloadProjectTags } = useProjectTags(
		issue?.project_id,
		workspaceSlug
	);
	const [tagsError, setTagsError] = useState<string | null>(null);
	const tagSave = useRef<{ inFlight: boolean; pending: string[] | null; created: boolean }>({
		inFlight: false,
		pending: null,
		created: false,
	});

	async function changeTags(names: string[]) {
		if (!issue) return;
		const known = [...(projectTags ?? []), ...(issue.tags ?? [])];
		const found = names.map((name) => ({
			name,
			tag: known.find((k) => foldTagName(k.name) === foldTagName(name)),
		}));
		const tags = found.map(({ name, tag }) =>
			tag
				? { id: tag.id, name: tag.name, color: tag.color ?? null }
				: { id: name, name, color: null }
		);
		setIssue((prev) => (prev ? { ...prev, labels: tags.map((t) => t.name), tags } : prev));
		setTagsError(null);

		const save = tagSave.current;
		save.created ||= found.some(({ tag }) => !tag);
		if (save.inFlight) {
			save.pending = names;
			return;
		}
		save.inFlight = true;
		let failed = false;
		let next: string[] | null = names;
		while (next) {
			save.pending = null;
			try {
				const res = await apiFetch<{ tags?: IssueTagRef[] }>(`/api/issues/${issueId}`, {
					workspaceSlug,
					method: "PATCH",
					body: { labels: next },
				});
				const saved = res?.tags;
				if (saved && !save.pending) {
					setIssue((prev) =>
						prev ? { ...prev, labels: saved.map((t) => t.name), tags: saved } : prev
					);
				}
			} catch (e) {
				failed = true;
				setTagsError(e instanceof ApiError ? e.detail : String(e));
			}
			next = save.pending;
		}
		save.inFlight = false;
		if (failed) await fetchIssue();
		if (save.created) {
			save.created = false;
			reloadProjectTags();
		}
	}

	return { projectTags, tagsError, changeTags };
}

type LiveIssueField =
	| "title"
	| "body"
	| "status"
	| "priority"
	| "assignees"
	| "sprint"
	| "type"
	| "labels";

function sameOrderedList(
	left: readonly string[] | undefined,
	right: readonly string[] | undefined
): boolean {
	const a = left ?? [];
	const b = right ?? [];
	return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameStringSet(
	left: readonly string[] | undefined,
	right: readonly string[] | undefined
): boolean {
	const a = [...(left ?? [])].sort();
	const b = [...(right ?? [])].sort();
	return sameOrderedList(a, b);
}

/** The issue fields a live reread can change; used only to decide whether to warn an editor. */
function changedIssueFields(previous: IssueData, next: IssueData): LiveIssueField[] {
	const changed: LiveIssueField[] = [];
	if (previous.title !== next.title) changed.push("title");
	if ((previous.body ?? "") !== (next.body ?? "")) changed.push("body");
	if ((previous.status_id ?? null) !== (next.status_id ?? null)) changed.push("status");
	if ((previous.priority ?? "") !== (next.priority ?? "")) changed.push("priority");
	if (
		!sameOrderedList(
			issueAssignees(previous).map((a) => a.id),
			issueAssignees(next).map((a) => a.id)
		)
	) {
		changed.push("assignees");
	}
	if ((previous.sprint_id ?? null) !== (next.sprint_id ?? null)) changed.push("sprint");
	if ((previous.type_id ?? null) !== (next.type_id ?? null)) changed.push("type");
	if (!sameStringSet(previous.labels, next.labels)) changed.push("labels");
	return changed;
}

/** The title editor replaces the heading with an input inside the issue header. */
function titleEditorOpen(root: HTMLElement | null): boolean {
	if (!root) return false;
	return root.querySelector("header input") !== null;
}

/** The description editor swaps the rendered body for the markdown editor. */
function descriptionEditorOpen(root: HTMLElement | null): boolean {
	if (!root) return false;
	for (const section of Array.from(root.querySelectorAll("section"))) {
		const label = section.querySelector("span");
		if (label?.textContent?.trim() !== t("issueDetail.description")) continue;
		return section.querySelector("textarea, input, [contenteditable='true'], .cm-editor") !== null;
	}
	return false;
}

/**
 * Fields changed elsewhere while this person is editing the same field. Their draft is
 * never overwritten either way — the child editors own local state — but showing the
 * conflict keeps a save from silently clobbering the other change.
 */
function liveConflictFields(
	previous: IssueData,
	next: IssueData,
	root: HTMLElement | null,
	bodyDraftExists: boolean
): LiveIssueField[] {
	const conflicts: LiveIssueField[] = [];
	for (const field of changedIssueFields(previous, next)) {
		if (field === "title" && titleEditorOpen(root)) conflicts.push(field);
		if (field === "body" && (bodyDraftExists || descriptionEditorOpen(root))) {
			conflicts.push(field);
		}
	}
	return conflicts;
}

/**
 * True when an issue.updated/status_changed hint only describes state this tab already
 * shows — the echo of a write made here (e.g. title/body/tags from a child section) — so
 * rereading would be redundant. Unknown patch keys fail closed: reread.
 */
function issueUpdatesAlreadyApplied(
	issue: IssueData | null,
	updates: Record<string, unknown>
): boolean {
	if (!issue) return false;
	const entries = Object.entries(updates);
	if (entries.length === 0) return false;
	for (const [key, value] of entries) {
		switch (key) {
			case "title":
				if (issue.title !== value) return false;
				break;
			case "body":
				if ((issue.body ?? "") !== (value ?? "")) return false;
				break;
			case "priority":
				if (issue.priority !== value) return false;
				break;
			case "status":
				if (issue.status_key !== value) return false;
				break;
			case "statusId":
				if ((issue.status_id ?? null) !== (value ?? null)) return false;
				break;
			case "typeId":
				if ((issue.type_id ?? null) !== (value ?? null)) return false;
				break;
			case "sprintId":
				if ((issue.sprint_id ?? null) !== (value ?? null)) return false;
				break;
			case "parentId":
				if ((issue.parent_id ?? null) !== (value ?? null)) return false;
				break;
			case "assigneeId":
				if ((issue.assignee_id ?? null) !== (value ?? null)) return false;
				break;
			case "assigneeIds": {
				const next = Array.isArray(value) ? value.map(String) : null;
				const current = issueAssignees(issue).map((a) => a.id);
				if (!next || !sameOrderedList(current, next)) return false;
				break;
			}
			case "labels": {
				const next = Array.isArray(value) ? value.map(String) : null;
				if (!next || !sameStringSet(issue.labels, next)) return false;
				break;
			}
			default:
				return false;
		}
	}
	return true;
}

function IssueBreadcrumb({ issue, backHref }: { issue: IssueData; backHref: string | null }) {
	return (
		<nav class="text-sm text-text-muted mb-5">
			{issue.type_key === "epic" ? (
				<a
					href={
						backHref ??
						`/epics${issue.project_id ? `?projectId=${encodeURIComponent(issue.project_id)}` : ""}`
					}
					class="text-text-muted no-underline inline-flex items-center gap-1 min-h-6 max-sm:min-h-11"
				>
					<ArrowLeftIcon className="h-4 w-4" aria-hidden="true" /> {t("pages.tabs.epics")}
				</a>
			) : (
				<a
					href={backHref ?? `/issues${issue.project_key ? `?project=${issue.project_key}` : ""}`}
					class="text-text-muted no-underline inline-flex items-center gap-1 min-h-6 max-sm:min-h-11"
				>
					<ArrowLeftIcon className="h-4 w-4" aria-hidden="true" /> {t("pages.tabs.issues")}
				</a>
			)}
		</nav>
	);
}

function IssueDetailView(
	props: Readonly<{
		issue: IssueData;
		issueId: string;
		workspaceSlug?: string;
		backHref: string | null;
		issueRef: string;
		copyUrl: string;
		blockedByLinks: IssueLink[];
		parentEpic: IssueData | null;
		childIssues: IssueData[];
		links: IssueLink[];
		fetchingLinks: boolean;
		fetchLinks: () => Promise<void>;
		attachments: Attachment[];
		fetchAttachments: () => Promise<void>;
		comments: Comment[];
		currentUserId: string | null;
		fetchComments: () => Promise<void>;
		statuses: TaskStatus[];
		taskTypes: TaskType[];
		members: Member[];
		sprints: SprintOption[];
		updatingStatus: boolean;
		updatingPriority: boolean;
		updatingAssignee: boolean;
		updatingSprint: boolean;
		updatingType: boolean;
		typeChangeError: string | null;
		changeStatus: (statusId: string) => void;
		changePriority: (priority: string) => void;
		changeAssignees: (assigneeIds: string[]) => void;
		changeSprint: (sprintId: string) => void;
		changeType: (typeId: string) => void;
		projectTags: ProjectTag[] | null;
		tagsError: string | null;
		changeTags: (names: string[]) => void;
		isPublicViewer: boolean;
		fetchIssue: () => Promise<void>;
		articleRef: RefObject<HTMLElement>;
	}>
) {
	const { issue, issueId, workspaceSlug } = props;
	return (
		<article ref={props.articleRef} class="max-w-[900px]">
			<IssueBreadcrumb issue={issue} backHref={props.backHref} />

			{/* Blocked-by banner */}
			{props.blockedByLinks.length > 0 && (
				<div
					role="alert"
					class="mb-4 px-[0.875rem] py-2 bg-warning-bg border border-warning-border rounded-md text-sm text-text-base flex items-center gap-2"
				>
					<span className="inline-flex">
						<ExclamationTriangleIcon className="h-4 w-4" aria-hidden="true" />
					</span>
					<span>{t("issueDetail.blockedBy", { count: props.blockedByLinks.length })}</span>
				</div>
			)}

			{/* Issue header */}
			<header class="mb-6">
				<div class="flex items-center gap-2 mb-3 flex-wrap">
					<RefChip issueRef={props.issueRef} copyUrl={props.copyUrl} />
					<PublicShareLink
						endpoint={`/api/issues/${issueId}/share`}
						workspaceSlug={workspaceSlug}
					/>
					<DeleteIssueButton
						issueId={issueId}
						workspaceSlug={workspaceSlug}
						backHref={props.backHref}
						projectKey={issue.project_key}
					/>
					{issue.type_name && (
						<Badge
							class="bg-surface border
								border-border font-medium text-text-muted"
						>
							{issue.type_name}
						</Badge>
					)}
					<ParentBadge parentEpic={props.parentEpic} />
				</div>

				<TitleSection
					issue={issue}
					issueId={issueId}
					workspaceSlug={workspaceSlug}
					fetchIssue={props.fetchIssue}
				/>
			</header>

			{/* Two-column body */}
			<div class="flex flex-row-reverse gap-8 items-start max-sm:flex-col">
				{/* ── Sidebar ── First in the DOM so phones read it first visually, by keyboard
				    and by screen reader alike (WCAG 1.3.2 / 2.4.3): status, priority and assignee
				    are what you open an issue to check. Desktop shows it on the right via
				    flex-row-reverse on the container. */}
				<div data-testid="issue-sidebar" class="contents max-sm:block max-sm:w-full">
					<SidebarPanel
						issue={issue}
						issueId={issueId}
						workspaceSlug={workspaceSlug}
						statuses={props.statuses}
						taskTypes={props.taskTypes}
						members={props.members}
						sprints={props.sprints}
						updatingStatus={props.updatingStatus}
						updatingPriority={props.updatingPriority}
						updatingAssignee={props.updatingAssignee}
						updatingSprint={props.updatingSprint}
						updatingType={props.updatingType}
						typeChangeError={props.typeChangeError}
						changeStatus={props.changeStatus}
						changePriority={props.changePriority}
						changeAssignees={props.changeAssignees}
						changeSprint={props.changeSprint}
						changeType={props.changeType}
						projectTags={props.projectTags}
						tagsError={props.tagsError}
						changeTags={props.changeTags}
						canEditTags={!props.isPublicViewer}
						fetchIssue={props.fetchIssue}
					/>
				</div>
				{/* ── Main column ── */}
				<div class="flex-1 min-w-0 max-sm:w-full">
					<BodySection
						issue={issue}
						issueId={issueId}
						workspaceSlug={workspaceSlug}
						fetchIssue={props.fetchIssue}
					/>

					<IssueFeedbackSection feedback={issue.feedback} />

					<ChildIssuesSection issue={issue} childIssues={props.childIssues} />

					<RelationsSection
						issueId={issueId}
						workspaceSlug={workspaceSlug}
						links={props.links}
						fetchingLinks={props.fetchingLinks}
						fetchLinks={props.fetchLinks}
						issueStatusCategory={issue.status_key === "done" ? "done" : issue.status_category}
					/>

					<AttachmentsSection
						issueId={issueId}
						workspaceSlug={workspaceSlug}
						attachments={props.attachments}
						fetchAttachments={props.fetchAttachments}
					/>

					<CommentsSection
						issueId={issueId}
						workspaceSlug={workspaceSlug}
						comments={props.comments}
						currentUserId={props.currentUserId}
						fetchComments={props.fetchComments}
					/>
				</div>
			</div>
		</article>
	);
}

export default function IssueDetail({
	issueId: issueIdProp,
	issueNumber,
	projectSlug,
	workspaceSlug,
}: Props) {
	const { issueId, readKey, resolveError, resolvedIssue, resolving } = useResolvedIssueId(
		issueIdProp,
		issueNumber,
		projectSlug,
		workspaceSlug
	);
	const backHref = useBackHref();

	const { links, fetchingLinks, fetchLinks } = useIssueLinks(readKey, workspaceSlug);
	const { attachments, fetchAttachments } = useIssueAttachments(issueId, workspaceSlug);

	const {
		issue,
		setIssue,
		comments,
		statuses,
		taskTypes,
		loading,
		error,
		issueDeleted,
		markIssueDeleted,
		members,
		currentUserId,
		isPublicViewer,
		identityReady,
		fetchIssue,
		fetchIssueData,
		fetchComments,
	} = useIssueCore({
		issueId,
		readKey,
		workspaceSlug,
		fetchLinks,
		fetchAttachments,
		seedIssue: resolvedIssue,
	});

	const { parentEpic, childIssues } = useEpicRelations(issue, workspaceSlug);

	const sprints = useIssueSprints(issue, workspaceSlug);

	const {
		updatingStatus,
		updatingPriority,
		updatingAssignee,
		updatingSprint,
		updatingType,
		typeChangeError,
		changeStatus,
		changePriority,
		changeAssignees,
		changeSprint,
		changeType,
	} = useIssueMutations({
		issue,
		setIssue,
		issueId,
		workspaceSlug,
		statuses,
		taskTypes,
		members,
		fetchIssue,
	});

	const { projectTags, tagsError, changeTags } = useIssueTags({
		issue,
		setIssue,
		issueId,
		workspaceSlug,
		fetchIssue,
	});

	// ── Live view (RFC #613) ──────────────────────────────────────────────────
	// Hints only make us reread issue fields and comments from REST; local editor and
	// composer state lives in the child sections, so a refresh never overwrites a draft.
	const articleRef = useRef<HTMLElement>(null);
	const liveIssueRef = useRef<IssueData | null>(issue);
	liveIssueRef.current = issue;
	const commentsRef = useRef<Comment[]>(comments);
	commentsRef.current = comments;
	const mutationBusyRef = useRef(false);
	mutationBusyRef.current =
		updatingStatus || updatingPriority || updatingAssignee || updatingSprint || updatingType;
	const pendingLive = useRef({ issue: false, comments: false });
	const [liveConflict, setLiveConflict] = useState(false);

	const scheduleLiveFlush = useLiveBurst(() => {
		void flushLive();
	}, 80);

	async function refreshIssueFromLive() {
		// An optimistic local mutation owns the issue until it settles; reading now could
		// put a pre-write server copy over it. Try again on the next tick.
		if (mutationBusyRef.current) {
			pendingLive.current.issue = true;
			scheduleLiveFlush();
			return;
		}
		const previous = liveIssueRef.current;
		const next = await fetchIssueData({ silent: true });
		if (!next || !previous || next.id !== previous.id) return;
		const bodyDraft = !!issueId && loadDraft(draftKey(workspaceSlug, issueId, "body")) !== null;
		if (liveConflictFields(previous, next, articleRef.current, bodyDraft).length > 0) {
			setLiveConflict(true);
		}
	}

	async function flushLive() {
		const pending = pendingLive.current;
		if (!pending.issue && !pending.comments) return;
		const needIssue = pending.issue;
		const needComments = pending.comments;
		pending.issue = false;
		pending.comments = false;
		if (needIssue) await refreshIssueFromLive();
		if (needComments) await fetchComments();
	}

	useLive({
		workspaceSlug,
		enabled: Boolean(issueId && issue) && identityReady && !isPublicViewer && !issueDeleted,
		projects: issue?.project_id ? [issue.project_id] : undefined,
		eventTypes: ["issue.*", "comment.*"],
		onEvent: (event) => {
			const data = event.data as {
				id?: unknown;
				issueId?: unknown;
				updates?: Record<string, unknown>;
			} | null;
			if (event.type.startsWith("comment.")) {
				if (!issueId || data?.issueId !== issueId) return;
				// Only skip a comment.created event whose id is already rendered locally
				// (this tab's own post, after its refetch landed). A same-author comment
				// from another tab/device is not in the list yet and must be refetched.
				if (event.type === "comment.created") {
					const commentId = data?.id;
					if (
						typeof commentId === "string" &&
						commentsRef.current.some((comment) => comment.id === commentId)
					) {
						return;
					}
				}
				pendingLive.current.comments = true;
				scheduleLiveFlush();
				return;
			}
			if (event.type === "issue.created") return;
			if (!issueId || data?.id !== issueId) return;
			if (event.type === "issue.updated" || event.type === "issue.status_changed") {
				const updates = data.updates && typeof data.updates === "object" ? data.updates : null;
				if (updates && issueUpdatesAlreadyApplied(liveIssueRef.current, updates)) return;
				pendingLive.current.issue = true;
				scheduleLiveFlush();
				return;
			}
			if (event.type === "issue.deleted") {
				pendingLive.current.issue = false;
				pendingLive.current.comments = false;
				markIssueDeleted();
			}
		},
		onResync: () => {
			pendingLive.current.issue = true;
			pendingLive.current.comments = true;
			scheduleLiveFlush();
		},
	});

	// Error first: a failed resolve leaves issueId empty, so this has to be checked
	// before the branches below or it would show as a permanent "Loading…".
	const loadError = error ?? resolveError;
	if (loadError) return <FormError>{t("issueDetail.loadError", { error: loadError })}</FormError>;
	if (issueDeleted)
		return (
			<FormError>
				{t("issueDetail.deleted")}{" "}
				<a href={backHref ?? `/issues${issue?.project_key ? `?project=${issue.project_key}` : ""}`}>
					{t("issueDetail.backToIssues")}
				</a>
			</FormError>
		);
	if (!issueId && !resolving)
		return (
			<p class="text-text-muted">
				{t("issueDetail.noIssueId.prefix")}
				<code>?id=…</code>
				{t("issueDetail.noIssueId.suffix")}
			</p>
		);
	// PROJ-431: paint as soon as the core issue is known rather than waiting on the
	// whole seven-request fan-out (statuses, members, files, links…). Every section
	// below already degrades on empty data and upgrades when it arrives — e.g.
	// StatusField renders a read-only label until `statuses` lands, then a <Select>.
	if (loading && !issue) return <Loading />;
	if (!issue) return null;

	const issueRef = formatIssueRef(issue.project_key, issue.number);
	const blockedByLinks = links.filter((l) => l.type === "blocked_by");
	const copyUrl = new URL(
		issueUrl(issue.project_key, issue.number, issue.title, issue.id),
		window.location.origin
	).href;

	return (
		<>
			{liveConflict && (
				<div
					role="status"
					class="mb-4 px-[0.875rem] py-2 bg-warning-bg border border-warning-border rounded-md text-sm text-text-base flex items-center gap-2 flex-wrap"
				>
					<span class="flex-1 min-w-0">{t("issueDetail.liveConflict")}</span>
					<button
						type="button"
						onClick={() => setLiveConflict(false)}
						class="underline bg-transparent border-0 p-0 text-inherit cursor-pointer font-[inherit]"
					>
						{t("common.dismiss")}
					</button>
				</div>
			)}
			<IssueDetailView
				issue={issue}
				issueId={issueId}
				workspaceSlug={workspaceSlug}
				backHref={backHref}
				issueRef={issueRef}
				copyUrl={copyUrl}
				blockedByLinks={blockedByLinks}
				parentEpic={parentEpic}
				childIssues={childIssues}
				links={links}
				fetchingLinks={fetchingLinks}
				fetchLinks={fetchLinks}
				attachments={attachments}
				fetchAttachments={fetchAttachments}
				comments={comments}
				currentUserId={currentUserId}
				fetchComments={fetchComments}
				statuses={statuses}
				taskTypes={taskTypes}
				members={members}
				sprints={sprints}
				updatingStatus={updatingStatus}
				updatingPriority={updatingPriority}
				updatingAssignee={updatingAssignee}
				updatingSprint={updatingSprint}
				updatingType={updatingType}
				typeChangeError={typeChangeError}
				changeStatus={changeStatus}
				changePriority={changePriority}
				changeAssignees={changeAssignees}
				changeSprint={changeSprint}
				changeType={changeType}
				projectTags={projectTags}
				tagsError={tagsError}
				changeTags={changeTags}
				isPublicViewer={isPublicViewer}
				fetchIssue={fetchIssue}
				articleRef={articleRef}
			/>
		</>
	);
}
