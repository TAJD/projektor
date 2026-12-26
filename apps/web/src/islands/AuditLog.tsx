import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { type MessageKey, t } from "../i18n";
import { formatDateTime } from "../lib/date";
import { ApiError, apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { type AuditEntry, describeEntry } from "./audit-log-format";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";
import Select from "./ui/Select";

const KINDS: Array<{ value: string; labelKey: MessageKey }> = [
	{ value: "", labelKey: "auditLog.filter.all" },
	{ value: "member", labelKey: "auditLog.filter.member" },
	{ value: "credential", labelKey: "auditLog.filter.credential" },
	{ value: "group", labelKey: "auditLog.filter.group" },
	{ value: "project", labelKey: "auditLog.filter.project" },
	{ value: "workspace", labelKey: "auditLog.filter.workspace" },
];

interface Page {
	items: AuditEntry[];
	nextCursor: string | null;
	retentionDays: number;
}

type Status = "loading" | "ready" | "error" | "forbidden";
type Announcement = { kind: "showing"; count: number } | { kind: "loaded"; count: number };

function kindFromUrl(): string {
	const kind = new URLSearchParams(location.search).get("kind");
	return KINDS.some((k) => k.value === kind) ? (kind as string) : "";
}

function Entry({ entry }: Readonly<{ entry: AuditEntry }>) {
	const { text, onBehalfOf, byEmail, affectedEmail } = describeEntry(entry);
	return (
		<li
			tabIndex={-1}
			class="py-3 px-4 border border-border rounded-md bg-surface [overflow-wrap:anywhere]"
		>
			<p class="m-0 text-sm text-text-base">{text}</p>
			{(byEmail || affectedEmail) && (
				<p class="m-0 mt-1 text-xs text-text-muted">
					{byEmail && <span class="block">{t("auditLog.by", { email: byEmail })}</span>}
					{affectedEmail && (
						<span class="block">{t("auditLog.affects", { email: affectedEmail })}</span>
					)}
				</p>
			)}
			<p class="m-0 mt-1 text-xs text-text-muted">
				<time dateTime={new Date(entry.createdAt * 1000).toISOString()}>
					{formatDateTime(entry.createdAt, { dateStyle: "medium", timeStyle: "short" })}
				</time>
				{onBehalfOf && <span> · {t("auditLog.onBehalfOf", { name: onBehalfOf })}</span>}
			</p>
		</li>
	);
}

export default function AuditLog({
	workspaceSlug: propWorkspaceSlug,
}: Readonly<{ workspaceSlug?: string }>) {
	const [kind, setKind] = useState<string | null>(null);
	const [status, setStatus] = useState<Status>("loading");
	// Set once the API has answered: until then this may not be someone who can see anything.
	const [allowed, setAllowed] = useState(false);
	const [items, setItems] = useState<AuditEntry[]>([]);
	const [cursor, setCursor] = useState<string | null>(null);
	const [retentionDays, setRetentionDays] = useState<number | null>(null);
	const [more, setMore] = useState<"idle" | "loading" | "error">("idle");
	const [announcement, setAnnouncement] = useState<Announcement | null>(null);
	const [focusIndex, setFocusIndex] = useState<number | null>(null);
	const request = useRef(0);
	const listRef = useRef<HTMLOListElement>(null);
	const filterRef = useRef<HTMLDivElement>(null);

	// Server-rendered output has no URL or hostname to read, so both wait for the browser.
	useEffect(() => setKind(kindFromUrl()), []);
	const slug = kind === null ? null : resolveWorkspaceSlug(propWorkspaceSlug);
	const kindOptions = KINDS.map((option) => ({ value: option.value, label: t(option.labelKey) }));

	const fetchPage = useCallback(
		(filter: string, after?: string) => {
			const params = new URLSearchParams();
			if (filter) params.set("entityType", filter);
			if (after) params.set("cursor", after);
			const query = params.size ? `?${params}` : "";
			return apiFetch<Page>(`/api/workspaces/${slug}/audit-log${query}`, {
				workspaceSlug: slug as string,
			});
		},
		[slug]
	);

	const fail = useCallback((e: unknown, otherwise: () => void) => {
		if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setStatus("forbidden");
		else otherwise();
	}, []);

	const load = useCallback(
		async (filter: string, { announce = false, focus = false } = {}) => {
			const id = ++request.current;
			setMore("idle");
			setAnnouncement(null);
			try {
				const page = await fetchPage(filter);
				if (id !== request.current) return;
				setItems(page.items);
				setCursor(page.nextCursor);
				setRetentionDays(page.retentionDays);
				setAllowed(true);
				setStatus("ready");
				if (announce) setAnnouncement({ kind: "showing", count: page.items.length });
				if (focus) setFocusIndex(0);
			} catch (e) {
				if (id === request.current) fail(e, () => setStatus("error"));
			}
		},
		[fetchPage, fail]
	);

	useEffect(() => {
		if (slug && kind !== null) load(kind);
		// Later filter changes load from their handler.
	}, [slug, load]);

	useEffect(() => {
		if (focusIndex === null) return;
		const entry = listRef.current?.children[focusIndex] as HTMLElement | undefined;
		// A retry can come back empty, leaving only the filter to take focus.
		(entry ?? filterRef.current?.querySelector("button"))?.focus();
		setFocusIndex(null);
	}, [focusIndex]);

	function changeKind(next: string) {
		if (next === kind) return;
		const url = new URL(location.href);
		if (next) url.searchParams.set("kind", next);
		else url.searchParams.delete("kind");
		history.replaceState(history.state, "", url);
		setKind(next);
		setStatus("loading");
		setItems([]);
		setCursor(null);
		load(next, { announce: true });
	}

	async function loadOlder() {
		if (more === "loading" || !cursor || kind === null) return;
		const id = ++request.current;
		const button = document.activeElement;
		const shown = items.length;
		setMore("loading");
		setAnnouncement(null);
		try {
			const page = await fetchPage(kind, cursor);
			if (id !== request.current) return;
			setItems((current) => [...current, ...page.items]);
			setCursor(page.nextCursor);
			setMore("idle");
			setAnnouncement({ kind: "loaded", count: page.items.length });
			// The button goes away with the last page, which would drop focus to the body.
			if (!page.nextCursor && document.activeElement === button) {
				setFocusIndex(Math.min(shown, shown + page.items.length - 1));
			}
		} catch (e) {
			if (id === request.current) fail(e, () => setMore("error"));
		}
	}

	if (kind !== null && !slug) {
		return <p class="text-sm text-text-muted">{t("auditLog.noWorkspace")}</p>;
	}

	if (status === "forbidden") {
		return (
			<EmptyState
				class="bg-surface rounded-lg border border-border"
				title={t("auditLog.forbidden.title")}
				description={t("auditLog.forbidden.description")}
				action={
					<Button as="a" href="/" variant="outline">
						{t("auditLog.forbidden.goToProjects")}
					</Button>
				}
			/>
		);
	}

	if (!allowed) {
		if (status !== "error") return <Loading text={t("auditLog.loading")} />;
		return (
			<div class="flex flex-col items-start gap-2">
				<FormError>{t("auditLog.loadFailed")}</FormError>
				<Button variant="outline" onClick={() => kind !== null && load(kind, { focus: true })}>
					{t("auditLog.tryAgain")}
				</Button>
			</div>
		);
	}

	return (
		<div>
			<p class="m-0 mb-4 text-sm text-text-muted">
				{t("auditLog.retention", { count: retentionDays ?? 0 })}
			</p>
			<div ref={filterRef} class="mb-4 sm:max-w-xs">
				<Select
					ariaLabel={t("auditLog.filter.label")}
					value={kind ?? ""}
					options={kindOptions}
					onChange={changeKind}
				/>
			</div>
			<p role="status" class="sr-only">
				{announcement?.kind === "showing" &&
					t("auditLog.announcement.showing", { count: announcement.count })}
				{announcement?.kind === "loaded" &&
					t("auditLog.announcement.loaded", { count: announcement.count })}
			</p>

			{status === "loading" && <Loading text={t("auditLog.loading")} />}

			{status === "error" && (
				<div class="flex flex-col items-start gap-2">
					<FormError>{t("auditLog.loadFailed")}</FormError>
					<Button variant="outline" onClick={() => kind !== null && load(kind, { focus: true })}>
						{t("auditLog.tryAgain")}
					</Button>
				</div>
			)}

			{status === "ready" && items.length === 0 && (
				<EmptyState
					class="bg-surface rounded-lg border border-border"
					title={kind ? t("auditLog.empty.filteredTitle") : t("auditLog.empty.title")}
					description={kind ? undefined : t("auditLog.empty.description")}
					action={
						kind ? (
							<Button
								variant="outline"
								onClick={() => {
									filterRef.current?.querySelector("button")?.focus();
									changeKind("");
								}}
							>
								{t("auditLog.showAll")}
							</Button>
						) : undefined
					}
				/>
			)}

			{items.length > 0 && (
				<ol
					ref={listRef}
					aria-label={t("auditLog.listLabel")}
					class="list-none m-0 p-0 flex flex-col gap-2"
				>
					{items.map((entry) => (
						<Entry key={entry.id} entry={entry} />
					))}
				</ol>
			)}

			{cursor && (
				<div class="mt-4 flex flex-col items-start gap-2">
					{more === "error" && <FormError>{t("auditLog.loadOlderFailed")}</FormError>}
					{/* Not `disabled` while loading: that would take keyboard focus away. */}
					<Button variant="outline" aria-disabled={more === "loading"} onClick={loadOlder}>
						{more === "loading"
							? t("common.loading")
							: more === "error"
								? t("auditLog.tryAgain")
								: t("auditLog.loadOlder")}
					</Button>
				</div>
			)}
		</div>
	);
}
