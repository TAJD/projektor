import { useCallback, useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { formatDateTime } from "../lib/date";
import { ApiError, apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { Loading } from "./ui/Loading";

interface Administrator {
	email: string;
	addedAt: number;
	addedBy: string | null;
	signedIn: boolean;
	isYou: boolean;
}

interface Workspace {
	id: string;
	name: string;
	slug: string;
	yourRole: string | null;
	owners: string[];
}

interface Overview {
	administrators: Administrator[];
	workspaces: Workspace[];
}

interface Entry {
	id: number;
	createdAt: number;
	actorEmail: string;
	action: "admin_added" | "admin_removed" | "ownership_taken";
	targetEmail: string | null;
	workspaceSlug: string | null;
}

interface ActivityPage {
	items: Entry[];
	nextCursor: number | null;
}

type Section = "administrators" | "workspaces" | "activity";
type Confirming = { remove: Administrator } | { own: Workspace } | null;
// "lost" is a change refused because the person stopped being an administrator meanwhile.
type Status = "loading" | "ready" | "error" | "forbidden" | "lost";

const CARD =
	"flex flex-col gap-2 py-3 px-4 border border-border rounded-md bg-surface [overflow-wrap:anywhere] sm:flex-row sm:items-center sm:justify-between";
const LIST = "list-none m-0 p-0 flex flex-col gap-2";

function roleLabel(role: string | null): string {
	switch (role) {
		case "owner":
			return t("deployment.role.owner");
		case "admin":
			return t("deployment.role.admin");
		case "member":
			return t("deployment.role.member");
		case "viewer":
			return t("deployment.role.viewer");
		default:
			return t("deployment.role.none");
	}
}

function sentence(entry: Entry): string {
	const actor = entry.actorEmail;
	switch (entry.action) {
		case "admin_added":
			return t("deployment.activity.added", { actor, target: entry.targetEmail ?? "" });
		case "admin_removed":
			return t("deployment.activity.removed", { actor, target: entry.targetEmail ?? "" });
		default:
			return t("deployment.activity.ownership", {
				actor,
				workspace: entry.workspaceSlug ?? "",
			});
	}
}

const when = (ts: number) => formatDateTime(ts, { dateStyle: "medium", timeStyle: "short" });

const refused = (e: unknown) => e instanceof ApiError && e.status === 403;

export default function DeploymentSettings({
	workspaceSlug: propWorkspaceSlug,
}: Readonly<{ workspaceSlug?: string }>) {
	const [status, setStatus] = useState<Status>("loading");
	const [overview, setOverview] = useState<Overview | null>(null);
	const [activity, setActivity] = useState<ActivityPage>({ items: [], nextCursor: null });
	const [address, setAddress] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<{ section: Section; text: string } | null>(null);
	const [confirming, setConfirming] = useState<Confirming>(null);

	const call = useCallback(
		<T,>(path: string, method?: string, body?: unknown) =>
			apiFetch<T>(`/auth/admin${path}`, {
				workspaceSlug: resolveWorkspaceSlug(propWorkspaceSlug) ?? undefined,
				method,
				body,
			}),
		[propWorkspaceSlug]
	);

	const load = useCallback(async () => {
		const [next, page] = await Promise.all([
			call<Overview>("/deployment"),
			call<ActivityPage>("/deployment/activity"),
		]);
		setOverview(next);
		setActivity(page);
		setStatus("ready");
	}, [call]);

	const firstLoad = useCallback(() => {
		setStatus("loading");
		load().catch((e) => setStatus(refused(e) ? "forbidden" : "error"));
	}, [load]);

	useEffect(firstLoad, [firstLoad]);

	async function change(
		section: Section,
		run: () => Promise<unknown>,
		explain: (e: ApiError) => string | null = () => null
	) {
		setBusy(true);
		setError(null);
		try {
			await run();
			// Past this point the change is saved, whatever the reload answers.
			await load().catch((e) => {
				if (refused(e)) setStatus("forbidden");
				else setError({ section, text: t("deployment.refreshFailed") });
			});
			return true;
		} catch (e) {
			if (refused(e)) setStatus("lost");
			else {
				const text = (e instanceof ApiError && explain(e)) || t("deployment.changeFailed");
				setError({ section, text });
			}
			return false;
		} finally {
			setBusy(false);
			setConfirming(null);
		}
	}

	async function add(event: Event) {
		event.preventDefault();
		const email = address.trim();
		if (!email || busy) return;
		const added = await change(
			"administrators",
			() => call("/administrators", "POST", { email }),
			(e) => (e.status === 400 ? t("deployment.admins.invalid") : null)
		);
		if (added) setAddress("");
	}

	async function remove(admin: Administrator) {
		const path = `/administrators/${encodeURIComponent(admin.email)}`;
		if (admin.isYou) {
			setBusy(true);
			setError(null);
			try {
				await call(path, "DELETE");
				setStatus("forbidden");
			} catch (e) {
				if (refused(e)) setStatus("lost");
				else {
					const last = overview?.administrators.length === 1;
					setError({
						section: "administrators",
						text:
							e instanceof ApiError && e.status === 409
								? t(last ? "deployment.admins.last" : "deployment.admins.needSignedIn")
								: t("deployment.changeFailed"),
					});
				}
			} finally {
				setBusy(false);
				setConfirming(null);
			}
			return;
		}
		await change("administrators", () => call(path, "DELETE"));
	}

	const own = (workspace: Workspace) =>
		change("workspaces", () => call(`/workspaces/${workspace.id}/ownership`, "POST"));

	async function loadOlder() {
		setBusy(true);
		setError(null);
		try {
			const page = await call<ActivityPage>(`/deployment/activity?before=${activity.nextCursor}`);
			setActivity((current) => ({
				items: [...current.items, ...page.items],
				nextCursor: page.nextCursor,
			}));
		} catch (e) {
			if (refused(e)) setStatus("lost");
			else setError({ section: "activity", text: t("deployment.loadFailed") });
		} finally {
			setBusy(false);
		}
	}

	if (status === "loading") return <Loading text={t("deployment.loading")} />;
	if (status === "forbidden")
		return <p class="text-sm text-text-muted">{t("deployment.forbidden")}</p>;
	if (status === "lost") return <FormError>{t("deployment.lost")}</FormError>;
	if (status === "error" || !overview) {
		return (
			<div class="flex flex-col items-start gap-2">
				<FormError>{t("deployment.loadFailed")}</FormError>
				<Button variant="outline" onClick={firstLoad}>
					{t("deployment.tryAgain")}
				</Button>
			</div>
		);
	}

	const errorIn = (section: Section) =>
		error?.section === section && <FormError>{error.text}</FormError>;

	const removing = confirming && "remove" in confirming ? confirming.remove : null;
	const owning = confirming && "own" in confirming ? confirming.own : null;
	const theirWorkspaces = removing
		? overview.workspaces
				.filter((w) => w.owners.some((o) => o.toLowerCase() === removing.email.toLowerCase()))
				.map((w) => w.name)
		: [];

	return (
		<div class="flex flex-col gap-8">
			<section aria-labelledby="deployment-admins">
				<h2 id="deployment-admins" class="section-title m-0 mb-3">
					{t("deployment.admins.title")}
				</h2>
				<form class="flex flex-col gap-2 mb-3 sm:flex-row sm:max-w-md" onSubmit={add} noValidate>
					<Input
						type="email"
						aria-label={t("deployment.admins.email")}
						placeholder={t("deployment.admins.email")}
						value={address}
						onInput={(e) => setAddress((e.target as HTMLInputElement).value)}
					/>
					<Button type="submit" variant="primary" disabled={busy || !address.trim()}>
						{t("deployment.admins.add")}
					</Button>
				</form>
				{errorIn("administrators")}
				<ul class={LIST} aria-label={t("deployment.admins.title")}>
					{overview.administrators.map((admin) => (
						<li key={admin.email} class={CARD}>
							<div>
								<p class="m-0 text-sm text-text-base">
									{admin.email}
									{admin.isYou && <span class="text-text-muted"> {t("deployment.you")}</span>}
								</p>
								<p class="m-0 text-xs text-text-muted">
									{admin.addedBy
										? t("deployment.admins.addedBy", {
												date: when(admin.addedAt),
												email: admin.addedBy,
											})
										: t("deployment.admins.addedByConfig")}
								</p>
								<p class="m-0 text-xs text-text-muted">
									{admin.signedIn
										? t("deployment.admins.signedIn")
										: t("deployment.admins.notSignedIn")}
								</p>
							</div>
							<Button
								variant="outline"
								class="shrink-0 justify-center"
								disabled={busy}
								aria-label={t("deployment.admins.removeNamed", { email: admin.email })}
								onClick={() => setConfirming({ remove: admin })}
							>
								{t("deployment.admins.remove")}
							</Button>
						</li>
					))}
				</ul>
			</section>

			<section aria-labelledby="deployment-workspaces">
				<h2 id="deployment-workspaces" class="section-title m-0 mb-3">
					{t("deployment.workspaces.title")}
				</h2>
				{errorIn("workspaces")}
				<ul class={LIST} aria-label={t("deployment.workspaces.title")}>
					{overview.workspaces.map((workspace) => (
						<li key={workspace.id} class={CARD}>
							<div>
								<p class="m-0 text-sm text-text-base">
									{workspace.name} <span class="text-text-muted">({workspace.slug})</span>
								</p>
								<p class="m-0 text-xs text-text-muted">
									{workspace.owners.length > 0 ? (
										t("deployment.workspaces.owners", { owners: workspace.owners.join(", ") })
									) : (
										<Badge class="font-medium bg-bg border border-border text-text-muted">
											{t("deployment.workspaces.noOwner")}
										</Badge>
									)}
								</p>
								<p class="m-0 text-xs text-text-muted">
									{t("deployment.workspaces.yourRole", { role: roleLabel(workspace.yourRole) })}
								</p>
							</div>
							{workspace.yourRole !== "owner" && (
								<Button
									variant="outline"
									class="shrink-0 justify-center"
									disabled={busy}
									aria-label={t("deployment.workspaces.takeNamed", { name: workspace.name })}
									onClick={() => setConfirming({ own: workspace })}
								>
									{t("deployment.workspaces.take")}
								</Button>
							)}
						</li>
					))}
				</ul>
			</section>

			<section aria-labelledby="deployment-activity">
				<h2 id="deployment-activity" class="section-title m-0 mb-3">
					{t("deployment.activity.title")}
				</h2>
				{activity.items.length === 0 ? (
					<p class="m-0 text-sm text-text-muted">{t("deployment.activity.empty")}</p>
				) : (
					<ol class={LIST} aria-label={t("deployment.activity.title")}>
						{activity.items.map((entry) => (
							<li key={entry.id} class="py-2 px-4 border border-border rounded-md bg-surface">
								<p class="m-0 text-sm text-text-base [overflow-wrap:anywhere]">{sentence(entry)}</p>
								<p class="m-0 text-xs text-text-muted">
									<time dateTime={new Date(entry.createdAt * 1000).toISOString()}>
										{when(entry.createdAt)}
									</time>
								</p>
							</li>
						))}
					</ol>
				)}
				{errorIn("activity")}
				{activity.nextCursor && (
					<Button variant="outline" class="mt-3" disabled={busy} onClick={loadOlder}>
						{t("deployment.activity.more")}
					</Button>
				)}
			</section>

			<ConfirmDialog
				open={!!removing}
				title={t("deployment.admins.removeTitle")}
				confirmLabel={t("deployment.admins.remove")}
				busy={busy}
				onConfirm={() => removing && remove(removing)}
				onCancel={() => setConfirming(null)}
			>
				{removing && (
					<div class="flex flex-col gap-2 [overflow-wrap:anywhere]">
						<p class="m-0">{t("deployment.admins.removeBody", { email: removing.email })}</p>
						{theirWorkspaces.length > 0 && (
							<p class="m-0">
								{t("deployment.admins.removeOwns", { workspaces: theirWorkspaces.join(", ") })}
							</p>
						)}
					</div>
				)}
			</ConfirmDialog>

			<ConfirmDialog
				open={!!owning}
				title={t("deployment.workspaces.take")}
				confirmLabel={t("deployment.workspaces.take")}
				tone="primary"
				busy={busy}
				onConfirm={() => owning && own(owning)}
				onCancel={() => setConfirming(null)}
			>
				{owning && (
					<p class="m-0 [overflow-wrap:anywhere]">
						{t("deployment.workspaces.takeBody", { name: owning.name })}
					</p>
				)}
			</ConfirmDialog>
		</div>
	);
}
