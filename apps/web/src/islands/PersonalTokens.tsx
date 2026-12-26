import { useCallback, useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { ApiError, apiFetch } from "../utils/api-client";
import { formatUnixDate } from "../utils/date-input";
import { PUBLIC_VIEWER_EMAIL } from "../utils/public-viewer";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { formatScopeList, pastClass } from "./TokenManager";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./ui/Table";

// PROJ-1271: tokens tied to no workspace. TokenManager's list is one workspace's tokens.

interface PersonalToken {
	id: string;
	name: string;
	scopes: string[];
	createdAt: number;
	lastUsedAt: number | null;
	expiresAt: number;
	/** Only in the deployment admin's list. */
	ownerName?: string;
	ownerEmail?: string;
}

interface Page {
	items: PersonalToken[];
	nextCursor: string | null;
}

// Long names and emails have no spaces to wrap at.
const WRAP = "[overflow-wrap:anywhere]";

const message = (e: unknown) => (e instanceof ApiError ? e.detail : String(e));
const lastUsed = (ts: number | null) =>
	ts === null ? t("settings.tokens.never") : formatUnixDate(ts);

function Owner({ token }: { token: PersonalToken }) {
	return (
		<>
			{token.ownerName}
			<div class="text-text-muted">{token.ownerEmail}</div>
		</>
	);
}

interface ListProps {
	tokens: PersonalToken[];
	showOwner: boolean;
	onSelect: (token: PersonalToken) => void;
}

function RevokeButton({
	token,
	onSelect,
}: {
	token: PersonalToken;
	onSelect: ListProps["onSelect"];
}) {
	return (
		<Button
			variant="danger"
			size="sm"
			aria-label={
				token.ownerEmail
					? t("settings.personalTokens.revokeNamedOwner", {
							name: token.name,
							email: token.ownerEmail,
						})
					: t("settings.personalTokens.revokeNamed", { name: token.name })
			}
			onClick={() => onSelect(token)}
		>
			{t("settings.tokens.revoke")}
		</Button>
	);
}

function TokenTable({ tokens, showOwner, onSelect }: ListProps) {
	return (
		<div class="overflow-x-auto max-sm:hidden">
			<Table>
				<TableHead>
					<TableRow>
						{showOwner && <TableHeaderCell>{t("settings.column.owner")}</TableHeaderCell>}
						<TableHeaderCell>{t("settings.name")}</TableHeaderCell>
						<TableHeaderCell>{t("settings.scope.label")}</TableHeaderCell>
						<TableHeaderCell>{t("settings.column.created")}</TableHeaderCell>
						<TableHeaderCell>{t("settings.column.expires")}</TableHeaderCell>
						<TableHeaderCell>{t("settings.column.lastUsed")}</TableHeaderCell>
						<TableHeaderCell />
					</TableRow>
				</TableHead>
				<TableBody>
					{tokens.map((token) => (
						<TableRow key={token.id}>
							{showOwner && (
								<TableCell class={`text-text-base ${WRAP}`}>
									<Owner token={token} />
								</TableCell>
							)}
							<TableCell class={`text-text-base font-medium ${WRAP}`}>{token.name}</TableCell>
							<TableCell muted>{formatScopeList(token.scopes)}</TableCell>
							<TableCell muted>{formatUnixDate(token.createdAt)}</TableCell>
							<TableCell class={`text-ui ${pastClass(token.expiresAt, "text-text-muted")}`}>
								{formatUnixDate(token.expiresAt)}
							</TableCell>
							<TableCell muted>{lastUsed(token.lastUsedAt)}</TableCell>
							<TableCell class="whitespace-nowrap">
								<RevokeButton token={token} onSelect={onSelect} />
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function TokenCards({ tokens, showOwner, onSelect }: ListProps) {
	return (
		<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
			{tokens.map((token) => (
				<div key={token.id} class={`py-3 px-4 border border-border rounded-md bg-surface ${WRAP}`}>
					<div class="text-sm text-text-base font-medium mb-2">{token.name}</div>
					<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-ui text-text-muted mb-3">
						{showOwner && (
							<>
								<dt class="font-semibold">{t("settings.column.owner")}</dt>
								<dd class="m-0">
									<Owner token={token} />
								</dd>
							</>
						)}
						<dt class="font-semibold">{t("settings.scope.label")}</dt>
						<dd class="m-0">{formatScopeList(token.scopes)}</dd>
						<dt class="font-semibold">{t("settings.column.created")}</dt>
						<dd class="m-0">{formatUnixDate(token.createdAt)}</dd>
						<dt class="font-semibold">{t("settings.column.expires")}</dt>
						<dd class={`m-0 ${pastClass(token.expiresAt, "")}`}>
							{formatUnixDate(token.expiresAt)}
						</dd>
						<dt class="font-semibold">{t("settings.column.lastUsed")}</dt>
						<dd class="m-0">{lastUsed(token.lastUsedAt)}</dd>
					</dl>
					<RevokeButton token={token} onSelect={onSelect} />
				</div>
			))}
		</div>
	);
}

interface SectionProps {
	everyone: boolean;
	workspaceSlug: string | undefined;
	/** Ids revoked from either list, so both drop them without reloading. */
	revoked: ReadonlySet<string>;
	onRevoked: (id: string) => void;
}

function usePersonalTokens(everyone: boolean, workspaceSlug: string | undefined) {
	const [tokens, setTokens] = useState<PersonalToken[] | null>(null);
	const [nextCursor, setNextCursor] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loadingMore, setLoadingMore] = useState(false);

	const load = useCallback(
		async (cursor?: string) => {
			setError(null);
			setLoadingMore(cursor !== undefined);
			try {
				if (everyone) {
					const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
					const page = await apiFetch<Page>(`/auth/admin/tokens${query}`, { workspaceSlug });
					setTokens((shown) => (cursor ? [...(shown ?? []), ...page.items] : page.items));
					setNextCursor(page.nextCursor);
				} else {
					setTokens(await apiFetch<PersonalToken[]>("/auth/tokens", { workspaceSlug }));
				}
			} catch (e) {
				setError(message(e));
			} finally {
				setLoadingMore(false);
			}
		},
		[everyone, workspaceSlug]
	);

	useEffect(() => {
		load();
	}, [load]);

	return { tokens, nextCursor, error, loadingMore, load };
}

function TokenSection({ everyone, workspaceSlug, revoked, onRevoked }: SectionProps) {
	const { tokens, nextCursor, error, loadingMore, load } = usePersonalTokens(
		everyone,
		workspaceSlug
	);
	const [selected, setSelected] = useState<PersonalToken | null>(null);
	const [revoking, setRevoking] = useState(false);
	const [revokeError, setRevokeError] = useState<string | null>(null);

	async function revoke(id: string) {
		setRevoking(true);
		setRevokeError(null);
		try {
			await apiFetch(`/auth/${everyone ? "admin/" : ""}tokens/${id}`, {
				method: "DELETE",
				workspaceSlug,
			});
			setSelected(null);
			onRevoked(id);
		} catch (e) {
			setRevokeError(message(e));
		} finally {
			setRevoking(false);
		}
	}

	function select(token: PersonalToken) {
		setSelected(token);
		setRevokeError(null);
	}

	const shown = tokens?.filter((token) => !revoked.has(token.id));

	return (
		<section class="mt-10">
			<header class="mb-4">
				<h2 class="section-title m-0 mb-1">
					{everyone
						? t("settings.personalTokens.everyoneHeading")
						: t("settings.personalTokens.ownHeading")}
				</h2>
				<p class="m-0 text-sm text-text-muted">
					{everyone
						? t("settings.personalTokens.everyoneDescription")
						: t("settings.personalTokens.ownDescription")}
				</p>
			</header>

			<ConfirmDialog
				open={selected !== null}
				title={t("settings.tokens.revokeTitle")}
				confirmLabel={revoking ? "…" : t("settings.tokens.revoke")}
				busy={revoking}
				onConfirm={() => selected && revoke(selected.id)}
				onCancel={() => setSelected(null)}
			>
				<span class={WRAP}>
					{selected?.ownerEmail
						? t("settings.personalTokens.revokeConfirmOwner", {
								name: selected.name,
								email: selected.ownerEmail,
							})
						: t("settings.personalTokens.revokeConfirm", { name: selected?.name })}
				</span>
				{revokeError && <FormError class="mt-2">{revokeError}</FormError>}
			</ConfirmDialog>

			{error && (
				<FormError class="mb-3">
					{t("settings.tokens.loadFailed", { error })}{" "}
					<Button variant="outline" size="sm" onClick={() => load(nextCursor ?? undefined)}>
						{t("common.retry")}
					</Button>
				</FormError>
			)}
			{!shown && !error && <Loading text={t("settings.personalTokens.loading")} />}
			{shown && shown.length === 0 && !nextCursor && (
				<EmptyState
					class="bg-surface rounded-lg border border-border"
					title={t("settings.personalTokens.empty")}
				/>
			)}
			{shown && shown.length > 0 && (
				<>
					<TokenTable tokens={shown} showOwner={everyone} onSelect={select} />
					<TokenCards tokens={shown} showOwner={everyone} onSelect={select} />
				</>
			)}
			{nextCursor && !error && (
				<Button
					variant="outline"
					class="mt-3"
					disabled={loadingMore}
					onClick={() => load(nextCursor)}
				>
					{loadingMore ? t("common.loading") : t("settings.personalTokens.loadMore")}
				</Button>
			)}
		</section>
	);
}

interface Me {
	user: { email: string };
	deploymentAdmin?: boolean;
}

export default function PersonalTokens({
	workspaceSlug: propWorkspaceSlug,
}: {
	workspaceSlug?: string;
}) {
	const workspaceSlug = resolveWorkspaceSlug(propWorkspaceSlug);
	const [me, setMe] = useState<Me | null>(null);
	const [revoked, setRevoked] = useState<ReadonlySet<string>>(new Set<string>());

	useEffect(() => {
		apiFetch<Me>("/auth/me", { workspaceSlug, on401: "throw" })
			.then(setMe)
			// The lists report their own errors; without this only the admin list stays hidden.
			.catch(() => setMe({ user: { email: "" } }));
	}, [workspaceSlug]);

	// The shared demo visitor has no tokens, and the API refuses them.
	if (!me || me.user.email === PUBLIC_VIEWER_EMAIL) return null;

	const onRevoked = (id: string) => setRevoked((ids) => new Set(ids).add(id));
	const shared = { workspaceSlug, revoked, onRevoked };

	return (
		<>
			<TokenSection everyone={false} {...shared} />
			{me.deploymentAdmin && <TokenSection everyone {...shared} />}
		</>
	);
}
