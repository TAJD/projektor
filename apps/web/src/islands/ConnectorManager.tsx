import { useCallback, useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { formatDate } from "../lib/date";
import { apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./ui/Table";

// PROJ-659: connector grants — the OAuth authorizations a user hands to Claude and
// similar clients. Deliberately a separate island from TokenManager rather than another
// section inside it: API tokens are workspace property and admin-only, while a grant is
// personal, so every member must see this list even when the token list 403s at them.

interface ConnectorGrant {
	id: string;
	client: string;
	clientId: string;
	scopes: string[];
	grantedAt: number;
	expiresAt: number;
}

interface Props {
	workspaceSlug?: string;
}

function formatGrantDate(ts: number): string {
	return formatDate(ts);
}

// Grant scopes are the OAuth names (`projektor:read`), not the `pk_` token's bare
// `read`/`write`, so match on the suffix rather than reusing TokenManager's helper.
function formatScopes(scopes: string[]): string {
	if (scopes.some((scope) => scope.endsWith(":write"))) return t("settings.scope.readWrite");
	if (scopes.some((scope) => scope.endsWith(":read"))) return t("settings.scope.readOnly");
	return scopes.join(", ") || "—";
}

interface RevokeState {
	onSelect: (id: string) => void;
}

function RevokeControl({ id, state }: { id: string; state: RevokeState }) {
	return (
		<Button variant="danger" size="sm" onClick={() => state.onSelect(id)}>
			{t("settings.connectors.disconnect")}
		</Button>
	);
}

function ConnectorTable({ grants, state }: { grants: ConnectorGrant[]; state: RevokeState }) {
	return (
		<div class="overflow-x-auto max-sm:hidden">
			<Table>
				<TableHead>
					<TableRow>
						<TableHeaderCell>{t("settings.column.application")}</TableHeaderCell>
						<TableHeaderCell>{t("settings.column.access")}</TableHeaderCell>
						<TableHeaderCell>{t("settings.column.connected")}</TableHeaderCell>
						<TableHeaderCell>{t("settings.column.expires")}</TableHeaderCell>
						<TableHeaderCell />
					</TableRow>
				</TableHead>
				<TableBody>
					{grants.map((grant) => (
						<TableRow key={grant.id}>
							<TableCell class="text-text-base font-medium">{grant.client}</TableCell>
							<TableCell muted>{formatScopes(grant.scopes)}</TableCell>
							<TableCell muted>{formatGrantDate(grant.grantedAt)}</TableCell>
							<TableCell muted>{formatGrantDate(grant.expiresAt)}</TableCell>
							<TableCell class="whitespace-nowrap">
								<RevokeControl id={grant.id} state={state} />
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function ConnectorCards({ grants, state }: { grants: ConnectorGrant[]; state: RevokeState }) {
	return (
		<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
			{grants.map((grant) => (
				<div key={grant.id} class="py-3 px-4 border border-border rounded-md bg-surface">
					<div class="text-sm text-text-base font-medium mb-2">{grant.client}</div>
					<dl class="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-ui text-text-muted mb-3">
						<dt class="font-semibold">{t("settings.column.access")}</dt>
						<dd class="m-0">{formatScopes(grant.scopes)}</dd>
						<dt class="font-semibold">{t("settings.column.connected")}</dt>
						<dd class="m-0">{formatGrantDate(grant.grantedAt)}</dd>
						<dt class="font-semibold">{t("settings.column.expires")}</dt>
						<dd class="m-0">{formatGrantDate(grant.expiresAt)}</dd>
					</dl>
					<RevokeControl id={grant.id} state={state} />
				</div>
			))}
		</div>
	);
}

export default function ConnectorManager({ workspaceSlug: propWorkspaceSlug }: Props) {
	const workspaceSlug = resolveWorkspaceSlug(propWorkspaceSlug);
	const [grants, setGrants] = useState<ConnectorGrant[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [forbidden, setForbidden] = useState(false);

	const [revokeId, setRevokeId] = useState<string | null>(null);
	const [revoking, setRevoking] = useState(false);
	const [revokeError, setRevokeError] = useState<string | null>(null);

	const fetchGrants = useCallback(async () => {
		if (!workspaceSlug) return;
		setLoading(true);
		setError(null);
		setForbidden(false);
		try {
			const data = await apiFetch<ConnectorGrant[]>(`/api/workspaces/${workspaceSlug}/connectors`, {
				workspaceSlug,
			});
			setGrants(Array.isArray(data) ? data : []);
		} catch (e) {
			if (String(e).includes(": 403")) {
				setForbidden(true);
			} else {
				setError(String(e));
			}
		} finally {
			setLoading(false);
		}
	}, [workspaceSlug]);

	useEffect(() => {
		fetchGrants();
	}, [fetchGrants]);

	async function handleRevoke(id: string) {
		if (!workspaceSlug) return;
		setRevoking(true);
		setRevokeError(null);
		try {
			await apiFetch(`/api/workspaces/${workspaceSlug}/connectors/${id}`, {
				method: "DELETE",
				workspaceSlug,
			});
			setRevokeId(null);
			await fetchGrants();
		} catch (e) {
			setRevokeError(String(e));
		} finally {
			setRevoking(false);
		}
	}

	const state: RevokeState = {
		onSelect: (id) => {
			setRevokeId(id);
			setRevokeError(null);
		},
	};

	if (!workspaceSlug) return null;
	if (loading) return <Loading text={t("settings.connectors.loading")} />;

	if (forbidden) {
		return (
			<div class="p-4 bg-surface border border-border rounded-md text-text-muted">
				<strong>{t("settings.connectors.membersOnlyStrong")}</strong>{" "}
				{t("settings.connectors.membersOnly")}
			</div>
		);
	}

	if (error) {
		return <FormError>{t("settings.connectors.loadFailed", { error })}</FormError>;
	}

	if (grants.length === 0) {
		return (
			<EmptyState
				class="bg-surface rounded-lg border border-border"
				title={t("settings.connectors.emptyTitle")}
				description={t("settings.connectors.emptyDescription")}
			/>
		);
	}

	return (
		<div>
			<p class="m-0 mb-5 text-sm text-text-muted">
				{t("settings.connectors.count", { count: grants.length })}
			</p>
			<ConfirmDialog
				open={revokeId !== null}
				title={t("settings.connectors.disconnectTitle")}
				confirmLabel={revoking ? "…" : t("common.yes")}
				cancelLabel={t("common.no")}
				busy={revoking}
				onConfirm={() => revokeId && handleRevoke(revokeId)}
				onCancel={() => setRevokeId(null)}
			>
				{t("settings.connectors.disconnectConfirm", {
					client: grants.find((g) => g.id === revokeId)?.client,
				})}
				{revokeError && <FormError class="mt-2">{revokeError}</FormError>}
			</ConfirmDialog>
			<ConnectorTable grants={grants} state={state} />
			<ConnectorCards grants={grants} state={state} />
		</div>
	);
}
