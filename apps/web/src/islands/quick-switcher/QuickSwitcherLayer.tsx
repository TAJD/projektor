// Loaded separately, once the button shows. Portalled to <body> because the top bar's
// scroll-hide transform would carry anything inside it off screen.
import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { type MessageRef, messageRef, renderUiError, t } from "../../i18n";
import { formatIssueRef } from "../../lib/issue-ref";
import { ApiError, ApiOfflineError, apiFetch } from "../../utils/api-client";
import { issueUrl } from "../../utils/issue-url";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Portal } from "../ui/Popover";

export interface Project {
	id: string;
	key: string;
}

export interface LayerProps {
	open: boolean;
	onClose: () => void;
	projects: Project[];
	workspaceSlug: string;
}

interface Issue {
	id: string;
	number: number;
	title: string;
	status: string;
	project_key: string | null;
}

interface Page {
	id: string;
	slug: string;
	title: string;
	project_id: string | null;
}

interface Found {
	query: string;
	issues: Issue[];
	pages: Page[];
	refFirst: boolean;
	failure: MessageRef | null;
}

interface Result {
	key: string;
	href: string;
	title: string;
	ref?: string;
	detail?: string;
}

const REF = /^[a-z][a-z0-9]*-\d+$/i;
const PER_GROUP = 6;
const DEBOUNCE_MS = 300;

async function find(query: string, workspaceSlug: string): Promise<Found> {
	const params = new URLSearchParams({ q: query, limit: `${PER_GROUP}`, titlePrefix: "true" });
	const get = <T,>(path: string) => apiFetch<T>(path, { workspaceSlug });
	const byRef = REF.test(query)
		? get<Issue>(`/api/issues/${query.toUpperCase()}`).catch((e) => {
				if (e instanceof ApiError && e.status === 404) return null;
				throw e;
			})
		: Promise.resolve(null);
	const [ref, issues, pages] = await Promise.allSettled([
		byRef,
		get<Issue[]>(`/api/issues/search?${params}`),
		get<Page[]>(`/api/wiki/search?${params}`),
	]);

	const named = ref.status === "fulfilled" ? ref.value : null;
	const others = issues.status === "fulfilled" ? issues.value : [];
	const rejected = [ref, issues, pages].filter((r) => r.status === "rejected");
	const issuesFailed = ref.status === "rejected" || issues.status === "rejected";
	let failure: MessageRef | null = null;
	if (rejected.length > 0) {
		const noneAnswered = issuesFailed && pages.status === "rejected";
		const offline = rejected.every((r) => r.reason instanceof ApiOfflineError);
		if (!noneAnswered) {
			failure = messageRef(
				issuesFailed ? "quickSwitcher.failedIssues" : "quickSwitcher.failedPages"
			);
		} else failure = messageRef(offline ? "quickSwitcher.offline" : "quickSwitcher.failed");
	}
	return {
		query,
		issues: named ? [named, ...others.filter((i) => i.id !== named.id)] : others,
		pages: pages.status === "fulfilled" ? pages.value : [],
		refFirst: !!named,
		failure,
	};
}

function groupsOf(found: Found, projects: Project[]) {
	const pages = {
		label: t("quickSwitcher.pages"),
		results: found.pages.map(
			(p): Result => ({
				key: p.id,
				href: `/wiki/${encodeURIComponent(p.slug)}`,
				title: p.title,
				detail: projects.find((project) => project.id === p.project_id)?.key,
			})
		),
	};
	const issues = {
		label: t("quickSwitcher.issues"),
		results: found.issues.map(
			(i): Result => ({
				key: i.id,
				href: issueUrl(i.project_key, i.number, i.title, i.id),
				title: i.title,
				ref: formatIssueRef(i.project_key, i.number),
				detail: i.status.replace(/_/g, " "),
			})
		),
	};
	return (found.refFirst ? [issues, pages] : [pages, issues]).filter((g) => g.results.length > 0);
}

function Search({
	inputRef,
	onClose,
	projects,
	workspaceSlug,
}: Omit<LayerProps, "open"> & { inputRef: RefObject<HTMLInputElement> }) {
	const [text, setText] = useState("");
	const [found, setFound] = useState<Found | null>(null);
	const [active, setActive] = useState(0);
	const query = text.trim();

	useEffect(() => {
		if (!query) return;
		let stale = false;
		const timer = setTimeout(async () => {
			const answer = await find(query, workspaceSlug);
			if (stale) return;
			setFound(answer);
			setActive(0);
		}, DEBOUNCE_MS);
		return () => {
			stale = true;
			clearTimeout(timer);
		};
	}, [query, workspaceSlug]);

	// Answers to earlier text must not look like matches for this one.
	const current = found?.query === query ? found : null;
	const groups = current ? groupsOf(current, projects) : [];
	const count = groups.reduce((n, g) => n + g.results.length, 0);
	const optionId = (index: number) => `quick-switcher-option-${index}`;

	useEffect(() => {
		document.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
	}, [active, current]);

	function onKeyDown(e: KeyboardEvent) {
		if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || count === 0) return;
		if (e.key === "ArrowDown") setActive((active + 1) % count);
		else if (e.key === "ArrowUp") setActive((active + count - 1) % count);
		else if (e.key === "Home") setActive(0);
		else if (e.key === "End") setActive(count - 1);
		// A click, so that the router and unsaved-change guards see an ordinary link.
		else if (e.key === "Enter" && !e.repeat) document.getElementById(optionId(active))?.click();
		else return;
		e.preventDefault();
	}

	let index = 0;
	return (
		<>
			<div class="flex gap-2 p-2 border-b border-border">
				<Input
					inputRef={inputRef}
					type="text"
					role="combobox"
					class="flex-1 min-w-0 text-base"
					aria-label={t("quickSwitcher.dialog")}
					aria-autocomplete="list"
					aria-expanded={count > 0}
					aria-controls="quick-switcher-list"
					aria-activedescendant={count > 0 ? optionId(active) : undefined}
					aria-describedby={query ? undefined : "quick-switcher-hint"}
					placeholder={t("quickSwitcher.placeholder")}
					autoComplete="off"
					autoCapitalize="off"
					spellcheck={false}
					enterKeyHint="go"
					maxLength={200}
					value={text}
					onInput={(e) => setText(e.currentTarget.value)}
					onKeyDown={onKeyDown}
				/>
				<button type="button" class="btn btn-ghost pointer-coarse:min-h-11" onClick={onClose}>
					{t("common.close")}
				</button>
			</div>
			<div class="min-h-0 overflow-y-auto overscroll-contain">
				{!query && (
					<p id="quick-switcher-hint" class="m-0 p-3 text-sm text-text-muted">
						{t("quickSwitcher.hint")}
					</p>
				)}
				{query && !current && (
					<p class="m-0 p-3 text-sm text-text-muted">{t("quickSwitcher.searching")}</p>
				)}
				{/* Always present, so screen readers hear what appears inside it. */}
				<div role="status">
					{current?.failure ? (
						<p class="m-0 p-3 text-sm text-danger-text">{renderUiError(current.failure)}</p>
					) : (
						current &&
						(count > 0 ? (
							<span class="sr-only">{t("quickSwitcher.results", { count })}</span>
						) : (
							<p class="m-0 p-3 text-sm text-text-muted">{t("quickSwitcher.none")}</p>
						))
					)}
				</div>
				<div id="quick-switcher-list" role="listbox" aria-label={t("quickSwitcher.dialog")}>
					{groups.map((group) => (
						// biome-ignore lint/a11y/useSemanticElements: a fieldset can't group listbox options
						<div key={group.label} role="group" aria-label={group.label} class="py-1">
							<div aria-hidden="true" class="px-3 py-1 text-xs font-semibold text-text-muted">
								{group.label}
							</div>
							{group.results.map((result) => {
								const i = index++;
								return (
									<a
										key={result.key}
										id={optionId(i)}
										role="option"
										aria-selected={i === active}
										tabIndex={-1}
										href={result.href}
										class={`flex items-center gap-2 px-3 py-2 text-sm no-underline text-text-base pointer-coarse:min-h-11 max-[640px]:min-h-11 ${i === active ? "bg-surface shadow-[inset_3px_0_0_var(--accent)]" : ""}`}
										onMouseMove={() => setActive(i)}
										onClick={(e) => {
											// Opening a new tab leaves the box as it was.
											if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) onClose();
										}}
									>
										{result.ref && (
											<span class="shrink-0 font-mono text-xs text-text-muted">{result.ref}</span>
										)}
										<span class="flex-1 min-w-0 [overflow-wrap:anywhere]">{result.title}</span>
										{result.detail && (
											<span class="shrink-0 text-xs text-text-muted">{result.detail}</span>
										)}
									</a>
								);
							})}
						</div>
					))}
				</div>
			</div>
		</>
	);
}

export function QuickSwitcherLayer({ open, onClose, ...rest }: LayerProps) {
	const inputRef = useRef<HTMLInputElement>(null);
	// Stable identity: the dialog rebinds its key handler when this changes.
	const close = useRef(onClose).current;

	// Before paint, so a letter typed straight after the shortcut reaches the box.
	useLayoutEffect(() => {
		if (open) inputRef.current?.focus();
	}, [open]);

	return (
		<Portal
			into={document.body}
			vnode={
				<div>
					<Dialog
						open={open}
						onClose={close}
						ariaLabel={t("quickSwitcher.dialog")}
						panelClass="bg-bg border border-border rounded-lg w-full max-w-[560px] max-h-[min(70dvh,32rem)] flex flex-col overflow-hidden mx-4 max-sm:self-start max-sm:mx-2 max-sm:mt-2 max-sm:max-h-[90dvh]"
					>
						<Search {...rest} onClose={close} inputRef={inputRef} />
					</Dialog>
				</div>
			}
		/>
	);
}
