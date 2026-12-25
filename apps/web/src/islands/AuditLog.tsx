import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { formatDateTime } from "../lib/date";
import { ApiError, apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { type AuditEntry, describeEntry } from "./audit-log-format";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";
import Select from "./ui/Select";

const KINDS = [
	{ value: "", label: "All changes" },
	{ value: "member", label: "Members" },
	{ value: "credential", label: "Tokens and connected apps" },
	{ value: "group", label: "Groups" },
	{ value: "project", label: "Project access" },
	{ value: "workspace", label: "Project creation" },
];

interface Page {
	items: AuditEntry[];
	nextCursor: string | null;
	retentionDays: number;
}

type Status = "loading" | "ready" | "error" | "forbidden";

function kindFromUrl(): string {
	const kind = new URLSearchParams(location.search).get("kind");
	return KINDS.some((k) => k.value === kind) ? (kind as string) : "";
}

const countOf = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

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
					{byEmail && <span class="block">By {byEmail}</span>}
					{affectedEmail && <span class="block">Affects {affectedEmail}</span>}
				</p>
			)}
			<p class="m-0 mt-1 text-xs text-text-muted">
				<time dateTime={new Date(entry.createdAt * 1000).toISOString()}>
					{formatDateTime(entry.createdAt, { dateStyle: "medium", timeStyle: "short" })}
				</time>
				{onBehalfOf && <span> · on behalf of {onBehalfOf}</span>}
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
	const [announcement, setAnnouncement] = useState("");
	const [focusIndex, setFocusIndex] = useState<number | null>(null);
	const request = useRef(0);
	const listRef = useRef<HTMLOListElement>(null);
	const filterRef = useRef<HTMLDivElement>(null);

	// Server-rendered output has no URL or hostname to read, so both wait for the browser.
	useEffect(() => setKind(kindFromUrl()), []);
	const slug = kind === null ? null : resolveWorkspaceSlug(propWorkspaceSlug);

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
			setAnnouncement("");
			try {
				const page = await fetchPage(filter);
				if (id !== request.current) return;
				setItems(page.items);
				setCursor(page.nextCursor);
				setRetentionDays(page.retentionDays);
				setAllowed(true);
				setStatus("ready");
				if (announce) setAnnouncement(`Showing ${countOf(page.items.length, "change")}.`);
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
		setAnnouncement("");
		try {
			const page = await fetchPage(kind, cursor);
			if (id !== request.current) return;
			setItems((current) => [...current, ...page.items]);
			setCursor(page.nextCursor);
			setMore("idle");
			setAnnouncement(`Loaded ${countOf(page.items.length, "older change")}.`);
			// The button goes away with the last page, which would drop focus to the body.
			if (!page.nextCursor && document.activeElement === button) {
				setFocusIndex(Math.min(shown, shown + page.items.length - 1));
			}
		} catch (e) {
			if (id === request.current) fail(e, () => setMore("error"));
		}
	}

	if (kind !== null && !slug) {
		return <p class="text-sm text-text-muted">No workspace configured.</p>;
	}

	if (status === "forbidden") {
		return (
			<EmptyState
				class="bg-surface rounded-lg border border-border"
				title="Only owners and admins can read the audit log."
				description="Ask an owner or admin of this workspace if you need to know who changed access."
				action={
					<Button as="a" href="/" variant="outline">
						Go to projects
					</Button>
				}
			/>
		);
	}

	if (!allowed) {
		if (status !== "error") return <Loading text="Loading the audit log…" />;
		return (
			<div class="flex flex-col items-start gap-2">
				<FormError>Couldn't load the audit log.</FormError>
				<Button variant="outline" onClick={() => kind !== null && load(kind, { focus: true })}>
					Try again
				</Button>
			</div>
		);
	}

	return (
		<div>
			<p class="m-0 mb-4 text-sm text-text-muted">
				Entries are kept for {countOf(retentionDays ?? 0, "day")}. Personal tokens not tied to one
				workspace aren't logged yet.
			</p>
			<div ref={filterRef} class="mb-4 sm:max-w-xs">
				<Select
					ariaLabel="Kind of change"
					value={kind ?? ""}
					options={KINDS}
					onChange={changeKind}
				/>
			</div>
			<p role="status" class="sr-only">
				{announcement}
			</p>

			{status === "loading" && <Loading text="Loading the audit log…" />}

			{status === "error" && (
				<div class="flex flex-col items-start gap-2">
					<FormError>Couldn't load the audit log.</FormError>
					<Button variant="outline" onClick={() => kind !== null && load(kind, { focus: true })}>
						Try again
					</Button>
				</div>
			)}

			{status === "ready" && items.length === 0 && (
				<EmptyState
					class="bg-surface rounded-lg border border-border"
					title={kind ? "No changes of this kind." : "No changes recorded yet."}
					description={
						kind
							? undefined
							: "Changes to members, tokens, connected apps, groups and project access appear here."
					}
					action={
						kind ? (
							<Button
								variant="outline"
								onClick={() => {
									filterRef.current?.querySelector("button")?.focus();
									changeKind("");
								}}
							>
								Show all changes
							</Button>
						) : undefined
					}
				/>
			)}

			{items.length > 0 && (
				<ol
					ref={listRef}
					aria-label="Audit log entries, newest first"
					class="list-none m-0 p-0 flex flex-col gap-2"
				>
					{items.map((entry) => (
						<Entry key={entry.id} entry={entry} />
					))}
				</ol>
			)}

			{cursor && (
				<div class="mt-4 flex flex-col items-start gap-2">
					{more === "error" && <FormError>Couldn't load older changes.</FormError>}
					{/* Not `disabled` while loading: that would take keyboard focus away. */}
					<Button variant="outline" aria-disabled={more === "loading"} onClick={loadOlder}>
						{more === "loading" ? "Loading…" : more === "error" ? "Try again" : "Load older"}
					</Button>
				</div>
			)}
		</div>
	);
}
