import { buildMcpAddCommandMultiline } from "@projektor/types";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import { formatUnixDate } from "../utils/date-input";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { type CredentialLimits, CredentialLimitsPanel } from "./CredentialLimitsPanel";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { ExclamationTriangleIcon, PlusIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./ui/Table";

interface ApiToken {
	id: string;
	name: string;
	scopes: string; // raw JSON string e.g. '["read","write"]'
	lastUsedAt: number | null;
	expiresAt: number | null;
	/** When it stops working unless its owner signs in first; null if nothing lapses. */
	lapsesAt?: number | null;
	createdAt: number;
}

interface NewTokenResult {
	id: string;
	token: string;
	name: string;
	scopes: string[];
	expiresAt: number | null;
}

interface Props {
	workspaceSlug?: string;
}

type TokenScope = "read" | "readwrite";

const SCOPE_READ = ["read"];
const SCOPE_READWRITE = ["read", "write"];

const TOKEN_CODE_CLASS =
	"flex-1 font-mono text-ui px-2 py-[0.375rem] bg-bg border border-border rounded-sm text-text-base break-all";
const MCP_COMMAND_CLASS =
	"font-mono text-xs px-3 py-2 bg-bg border border-border rounded-sm text-text-muted break-all " +
	"whitespace-pre-wrap leading-[1.6]";

function parseScopes(raw: string): string[] {
	try {
		return JSON.parse(raw) as string[];
	} catch {
		return [];
	}
}

function formatDate(ts: number | null): string {
	if (ts === null) return "Never";
	return formatUnixDate(ts);
}

function formatScopes(raw: string): string {
	return formatScopeList(parseScopes(raw));
}

export function formatScopeList(scopes: string[]): string {
	if (scopes.includes("*")) return "Full access (*)";
	if (scopes.includes("write")) return "Read + Write";
	if (scopes.includes("read")) return "Read-only";
	return scopes.join(", ") || "—";
}

function buildMcpCommand(
	mcpCommandTemplate: string | null,
	mcpUrl: string | null,
	workspaceSlug: string,
	token: string
): string {
	if (mcpCommandTemplate) {
		return mcpCommandTemplate.replace("{{TOKEN}}", token);
	}
	if (!mcpUrl) return "";
	return buildMcpAddCommandMultiline({ workspaceSlug, mcpUrl, token });
}

async function copyToClipboard(text: string) {
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		// Clipboard API unavailable; user can manually copy
	}
}

async function loadWorkspaceMeta(
	workspaceSlug: string,
	setWorkspaceId: (id: string) => void,
	setMcpCommandTemplate: (tpl: string) => void
) {
	try {
		const data = await apiFetch<{ id: string }>(`/api/workspaces/${workspaceSlug}`, {
			workspaceSlug,
		});
		setWorkspaceId(data.id);
	} catch {
		// non-fatal
	}
	try {
		const data = await apiFetch<{ mcpAddCommandTemplate: string }>(
			`/api/workspaces/${workspaceSlug}/mcp-info`,
			{
				workspaceSlug,
			}
		);
		setMcpCommandTemplate(data.mcpAddCommandTemplate);
	} catch {
		// non-fatal
	}
}

interface FetchTokensSetters {
	setLoading: (v: boolean) => void;
	setError: (v: string | null) => void;
	setForbidden: (v: boolean) => void;
	setTokens: (v: ApiToken[]) => void;
}

async function fetchTokensRequest(workspaceSlug: string, setters: FetchTokensSetters) {
	setters.setLoading(true);
	setters.setError(null);
	setters.setForbidden(false);
	try {
		const data = await apiFetch<ApiToken[]>(`/api/workspaces/${workspaceSlug}/tokens`, {
			workspaceSlug,
		});
		setters.setTokens(Array.isArray(data) ? data : []);
	} catch (e) {
		if (String(e).includes(": 403")) {
			setters.setForbidden(true);
		} else {
			setters.setError(String(e));
		}
	} finally {
		setters.setLoading(false);
	}
}

function buildCreateTokenBody(
	name: string,
	scope: TokenScope,
	expiryDays: string
): Record<string, unknown> {
	const scopes = scope === "read" ? SCOPE_READ : SCOPE_READWRITE;
	const body: Record<string, unknown> = { name: name.trim(), scopes };
	const days = parseInt(expiryDays.trim(), 10);
	if (expiryDays && days > 0) body.expiresInDays = days;
	return body;
}

function formatExpiry(ts: number | null): string {
	return ts === null ? "No expiry" : formatDate(ts);
}

function formatLapse(ts: number | null | undefined): string {
	if (ts === null || ts === undefined) return "—";
	return ts < Date.now() / 1000 ? "Lapsed" : formatDate(ts);
}

export function pastClass(ts: number | null | undefined, otherwise: string): string {
	return ts && ts < Date.now() / 1000 ? "text-danger-text" : otherwise;
}

export function validateExpiryDays(expiryDays: string, maxDays = 365): string | null {
	const v = expiryDays.trim();
	if (v === "") return null;
	if (!/^\d+$/.test(v)) return "Enter the expiry as a whole number of days, like 90";
	const n = Number(v);
	if (n < 1 || n > maxDays) return `Expiry must be between 1 and ${maxDays} days`;
	return null;
}

interface CreateTokenInput {
	workspaceSlug: string | undefined;
	name: string;
	scope: TokenScope;
	expiryDays: string;
	maxDays: number | undefined;
}

interface CreateTokenSetters {
	setCreating: (v: boolean) => void;
	setCreateError: (v: string | null) => void;
	setNewToken: (v: NewTokenResult | null) => void;
}

async function performCreate(
	input: CreateTokenInput,
	setters: CreateTokenSetters,
	refetch: () => Promise<void>
) {
	const { workspaceSlug, name, scope, expiryDays, maxDays } = input;
	if (!workspaceSlug || !name.trim()) return;
	// The field is free text (GOV.UK pattern), so validate here: an unparseable value must
	// not silently become the default.
	const expiryError = validateExpiryDays(expiryDays, maxDays);
	if (expiryError) {
		setters.setCreateError(expiryError);
		return;
	}
	setters.setCreating(true);
	setters.setCreateError(null);
	try {
		const body = buildCreateTokenBody(name, scope, expiryDays);
		const result = await apiFetch<NewTokenResult>(`/api/workspaces/${workspaceSlug}/tokens`, {
			method: "POST",
			workspaceSlug,
			body,
		});
		setters.setNewToken(result);
		await refetch();
	} catch (e) {
		setters.setCreateError(String(e));
	} finally {
		setters.setCreating(false);
	}
}

interface RevokeTokenSetters {
	setRevoking: (v: boolean) => void;
	setRevokeError: (v: string | null) => void;
	setRevokeId: (v: string | null) => void;
}

async function performRevoke(
	workspaceSlug: string | undefined,
	id: string,
	setters: RevokeTokenSetters,
	refetch: () => Promise<void>
) {
	if (!workspaceSlug) return;
	setters.setRevoking(true);
	setters.setRevokeError(null);
	try {
		await apiFetch(`/api/workspaces/${workspaceSlug}/tokens/${id}`, {
			method: "DELETE",
			workspaceSlug,
		});
		setters.setRevokeId(null);
		await refetch();
	} catch (e) {
		setters.setRevokeError(String(e));
	} finally {
		setters.setRevoking(false);
	}
}

interface NewTokenPanelProps {
	newToken: NewTokenResult;
	mcpCommandTemplate: string | null;
	mcpUrl: string | null;
	workspaceSlug: string;
	onDone: () => void;
}

function NewTokenPanel({
	newToken,
	mcpCommandTemplate,
	mcpUrl,
	workspaceSlug,
	onDone,
}: NewTokenPanelProps) {
	const command = buildMcpCommand(mcpCommandTemplate, mcpUrl, workspaceSlug, newToken.token);
	return (
		<div class="bg-surface border border-border rounded-md p-4 mt-4">
			<p class="m-0 mb-2 font-semibold text-sm text-text-base">
				Token created: <span class="font-mono text-ui text-text-muted">{newToken.name}</span>
			</p>
			<p class="text-danger-text text-ui my-1 flex items-center gap-1.5">
				<ExclamationTriangleIcon className="h-4 w-4" aria-hidden="true" /> Copy this token now — you
				won't be able to see it again.
			</p>
			{newToken.expiresAt && (
				<p class="text-ui text-text-muted my-1">Expires {formatDate(newToken.expiresAt)}.</p>
			)}
			<div class="flex items-center gap-2 my-2">
				<code class={TOKEN_CODE_CLASS}>{newToken.token}</code>
				<Button variant="outline" onClick={() => copyToClipboard(newToken.token)}>
					Copy
				</Button>
			</div>

			{(mcpCommandTemplate || mcpUrl) && (
				<div class="mt-4">
					<p class="m-0 mb-[0.375rem] text-ui font-semibold text-text-muted">
						Connect with this token:
					</p>
					<div class={MCP_COMMAND_CLASS}>{command}</div>
					<Button variant="outline" class="mt-2" onClick={() => copyToClipboard(command)}>
						Copy command
					</Button>
					<p class="m-0 mt-[0.375rem] text-xs text-text-muted">
						Run this command in a terminal to connect Claude Code to this workspace. In another
						client, add the same MCP server URL and send the token as an{" "}
						<code>Authorization: Bearer &lt;token&gt;</code> header.
					</p>
				</div>
			)}

			<div class="mt-4">
				<Button variant="outline" onClick={onDone}>
					Done
				</Button>
			</div>
		</div>
	);
}

interface CreateTokenFormProps {
	nameInputRef: { current: HTMLInputElement | null };
	createName: string;
	setCreateName: (v: string) => void;
	createScope: TokenScope;
	setCreateScope: (v: TokenScope) => void;
	createExpiry: string;
	setCreateExpiry: (v: string) => void;
	maxDays: number | undefined;
	createError: string | null;
	creating: boolean;
	onSubmit: (e: Event) => void;
	onCancel: () => void;
}

function CreateTokenForm({
	nameInputRef,
	createName,
	setCreateName,
	createScope,
	setCreateScope,
	createExpiry,
	setCreateExpiry,
	maxDays,
	createError,
	creating,
	onSubmit,
	onCancel,
}: CreateTokenFormProps) {
	return (
		<form onSubmit={onSubmit}>
			<h3 class="subsection-title m-0 mb-4">New API token</h3>

			<Field label="Name" htmlFor="tok-name" required class="flex flex-col gap-1 mb-[0.875rem]">
				<Input
					inputRef={nameInputRef}
					id="tok-name"
					type="text"
					placeholder="e.g. Claude Code agent"
					value={createName}
					onInput={(e) => setCreateName((e.target as HTMLInputElement).value)}
					required
					maxLength={100}
				/>
			</Field>

			<div class="flex flex-col gap-1 mb-[0.875rem]">
				<span class="text-ui font-semibold text-text-muted">Scope</span>
				<div class="flex flex-col gap-[0.375rem]">
					<label class="flex items-center gap-2 cursor-pointer text-sm text-text-base">
						<input
							type="radio"
							name="scope"
							checked={createScope === "readwrite"}
							onChange={() => setCreateScope("readwrite")}
						/>
						Read + Write (recommended)
					</label>
					<label class="flex items-center gap-2 cursor-pointer text-sm text-text-base">
						<input
							type="radio"
							name="scope"
							checked={createScope === "read"}
							onChange={() => setCreateScope("read")}
						/>
						Read-only
					</label>
				</div>
			</div>

			<Field
				label="Expires in (days, optional)"
				htmlFor="tok-expiry"
				help={
					maxDays
						? `The workspace limit is ${maxDays} days. Leave blank to use it.`
						: "Leave blank to use the workspace limit."
				}
				class="flex flex-col gap-1 mb-[0.875rem]"
			>
				<Input
					id="tok-expiry"
					class="sm:max-w-[240px]"
					type="text"
					inputMode="numeric"
					spellcheck={false}
					autoComplete="off"
					placeholder={`e.g. ${Math.min(maxDays ?? 30, 30)}`}
					value={createExpiry}
					onInput={(e) => setCreateExpiry((e.target as HTMLInputElement).value)}
				/>
			</Field>

			{createError && <FormError class="m-0 mb-3">{createError}</FormError>}

			<div class="flex gap-2">
				<Button type="submit" variant="primary" disabled={creating || !createName.trim()}>
					{creating ? "Creating…" : "Create token"}
				</Button>
				<Button variant="outline" onClick={onCancel} disabled={creating}>
					Cancel
				</Button>
			</div>
		</form>
	);
}

interface CreateTokenSectionProps {
	newToken: NewTokenResult | null;
	mcpCommandTemplate: string | null;
	mcpUrl: string | null;
	workspaceSlug: string;
	nameInputRef: { current: HTMLInputElement | null };
	createName: string;
	setCreateName: (v: string) => void;
	createScope: TokenScope;
	setCreateScope: (v: TokenScope) => void;
	createExpiry: string;
	setCreateExpiry: (v: string) => void;
	maxDays: number | undefined;
	createError: string | null;
	creating: boolean;
	onSubmit: (e: Event) => void;
	onCancel: () => void;
	onDone: () => void;
}

function CreateTokenSection(props: CreateTokenSectionProps) {
	return (
		<div class="mb-6 px-5 py-4 bg-surface border border-border rounded-lg">
			{props.newToken ? (
				<NewTokenPanel
					newToken={props.newToken}
					mcpCommandTemplate={props.mcpCommandTemplate}
					mcpUrl={props.mcpUrl}
					workspaceSlug={props.workspaceSlug}
					onDone={props.onDone}
				/>
			) : (
				<CreateTokenForm
					nameInputRef={props.nameInputRef}
					createName={props.createName}
					setCreateName={props.setCreateName}
					createScope={props.createScope}
					setCreateScope={props.setCreateScope}
					createExpiry={props.createExpiry}
					setCreateExpiry={props.setCreateExpiry}
					maxDays={props.maxDays}
					createError={props.createError}
					creating={props.creating}
					onSubmit={props.onSubmit}
					onCancel={props.onCancel}
				/>
			)}
		</div>
	);
}

interface TokenTableRowProps {
	tok: ApiToken;
	onSelectRevoke: (id: string) => void;
}

function TokenTableRow({ tok, onSelectRevoke }: TokenTableRowProps) {
	return (
		<TableRow>
			<TableCell class="text-text-base font-medium">{tok.name}</TableCell>
			<TableCell muted>{formatScopes(tok.scopes)}</TableCell>
			<TableCell muted>{formatDate(tok.createdAt)}</TableCell>
			<TableCell class={`text-ui ${pastClass(tok.expiresAt, "text-text-muted")}`}>
				{formatExpiry(tok.expiresAt)}
			</TableCell>
			<TableCell class={`text-ui ${pastClass(tok.lapsesAt, "text-text-muted")}`}>
				{formatLapse(tok.lapsesAt)}
			</TableCell>
			<TableCell muted>{formatDate(tok.lastUsedAt)}</TableCell>
			<TableCell class="whitespace-nowrap">
				<TokenRevokeControl tok={tok} onSelectRevoke={onSelectRevoke} />
			</TableCell>
		</TableRow>
	);
}

function TokenRevokeControl({ tok, onSelectRevoke }: TokenTableRowProps) {
	return (
		<Button variant="danger" size="sm" onClick={() => onSelectRevoke(tok.id)}>
			Revoke
		</Button>
	);
}

function TokenMobileCards({ tokens, onSelectRevoke }: TokenTableProps) {
	return (
		<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
			{tokens.map((tok) => (
				<div key={tok.id} class="py-3 px-4 border border-border rounded-md bg-surface">
					<div class="text-sm text-text-base font-medium mb-2">{tok.name}</div>
					<dl class="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-ui text-text-muted mb-3">
						<dt class="font-semibold">Scope</dt>
						<dd class="m-0">{formatScopes(tok.scopes)}</dd>
						<dt class="font-semibold">Created</dt>
						<dd class="m-0">{formatDate(tok.createdAt)}</dd>
						<dt class="font-semibold">Expires</dt>
						<dd class={`m-0 ${pastClass(tok.expiresAt, "")}`}>{formatExpiry(tok.expiresAt)}</dd>
						<dt class="font-semibold">Lapses</dt>
						<dd class={`m-0 ${pastClass(tok.lapsesAt, "")}`}>{formatLapse(tok.lapsesAt)}</dd>
						<dt class="font-semibold">Last used</dt>
						<dd class="m-0">{formatDate(tok.lastUsedAt)}</dd>
					</dl>
					<TokenRevokeControl tok={tok} onSelectRevoke={onSelectRevoke} />
				</div>
			))}
		</div>
	);
}

interface TokenTableProps {
	tokens: ApiToken[];
	onSelectRevoke: (id: string) => void;
}

function TokenTable({ tokens, onSelectRevoke }: TokenTableProps) {
	if (tokens.length === 0) {
		return (
			<EmptyState
				class="bg-surface rounded-lg border border-border"
				title="No API tokens yet."
				description="Create a token to allow agents and scripts to authenticate."
			/>
		);
	}
	return (
		<>
			{tokens.some((t) => t.lapsesAt) && (
				<p class="mt-0 mb-3 text-xs text-text-muted">
					A token lapses on the date shown unless its owner signs in to the web app first. Each
					sign-in moves the date.
				</p>
			)}
			<div class="overflow-x-auto max-sm:hidden">
				<Table>
					<TableHead>
						<TableRow>
							<TableHeaderCell>Name</TableHeaderCell>
							<TableHeaderCell>Scope</TableHeaderCell>
							<TableHeaderCell>Created</TableHeaderCell>
							<TableHeaderCell>Expires</TableHeaderCell>
							<TableHeaderCell>Lapses</TableHeaderCell>
							<TableHeaderCell>Last used</TableHeaderCell>
							<TableHeaderCell></TableHeaderCell>
						</TableRow>
					</TableHead>
					<TableBody>
						{tokens.map((tok) => (
							<TokenTableRow key={tok.id} tok={tok} onSelectRevoke={onSelectRevoke} />
						))}
					</TableBody>
				</Table>
			</div>
			<TokenMobileCards tokens={tokens} onSelectRevoke={onSelectRevoke} />
		</>
	);
}

interface TokenManagerContentProps {
	tokens: ApiToken[];
	showCreate: boolean;
	openCreate: () => void;
	newToken: NewTokenResult | null;
	mcpCommandTemplate: string | null;
	mcpUrl: string | null;
	workspaceSlug: string;
	nameInputRef: { current: HTMLInputElement | null };
	createName: string;
	setCreateName: (v: string) => void;
	createScope: TokenScope;
	setCreateScope: (v: TokenScope) => void;
	createExpiry: string;
	setCreateExpiry: (v: string) => void;
	createError: string | null;
	creating: boolean;
	onSubmit: (e: Event) => void;
	closeCreate: () => void;
	onSelectRevoke: (id: string) => void;
	limits: CredentialLimits | null;
	onLimitsSaved: (limits: CredentialLimits) => void;
}

function TokenManagerContent({
	tokens,
	showCreate,
	openCreate,
	newToken,
	mcpCommandTemplate,
	mcpUrl,
	workspaceSlug,
	nameInputRef,
	createName,
	setCreateName,
	createScope,
	setCreateScope,
	createExpiry,
	setCreateExpiry,
	createError,
	creating,
	onSubmit,
	closeCreate,
	onSelectRevoke,
	limits,
	onLimitsSaved,
}: TokenManagerContentProps) {
	return (
		<div>
			{limits && (
				<CredentialLimitsPanel
					workspaceSlug={workspaceSlug}
					limits={limits}
					onSaved={onLimitsSaved}
				/>
			)}

			<div class="flex justify-between items-center mb-5">
				<p class="m-0 text-sm text-text-muted">
					{tokens.length} token{tokens.length !== 1 ? "s" : ""}
				</p>
				{!showCreate && (
					<Button variant="primary" onClick={openCreate}>
						<PlusIcon className="h-4 w-4" aria-hidden="true" /> New token
					</Button>
				)}
			</div>

			{showCreate && (
				<CreateTokenSection
					newToken={newToken}
					mcpCommandTemplate={mcpCommandTemplate}
					mcpUrl={mcpUrl}
					workspaceSlug={workspaceSlug}
					nameInputRef={nameInputRef}
					createName={createName}
					setCreateName={setCreateName}
					createScope={createScope}
					setCreateScope={setCreateScope}
					createExpiry={createExpiry}
					setCreateExpiry={setCreateExpiry}
					maxDays={limits?.maxTokenLifetimeDays}
					createError={createError}
					creating={creating}
					onSubmit={onSubmit}
					onCancel={closeCreate}
					onDone={closeCreate}
				/>
			)}

			<TokenTable tokens={tokens} onSelectRevoke={onSelectRevoke} />
		</div>
	);
}

function useWorkspaceMcpMeta(workspaceSlug: string | undefined) {
	const [workspaceId, setWorkspaceId] = useState<string | null>(null);
	const [mcpCommandTemplate, setMcpCommandTemplate] = useState<string | null>(null);

	useEffect(() => {
		if (workspaceSlug) {
			loadWorkspaceMeta(workspaceSlug, setWorkspaceId, setMcpCommandTemplate);
		}
	}, [workspaceSlug]);

	const origin = typeof window !== "undefined" ? window.location.origin : "";
	const mcpUrl = workspaceId ? `${origin}/mcp/${workspaceId}` : null;

	return { mcpCommandTemplate, mcpUrl };
}

function useCredentialLimits(workspaceSlug: string | undefined) {
	const [limits, setLimits] = useState<CredentialLimits | null>(null);

	useEffect(() => {
		if (!workspaceSlug) return;
		apiFetch<CredentialLimits>(`/api/workspaces/${workspaceSlug}/credential-limits`, {
			workspaceSlug,
		})
			.then((data) => {
				if (typeof data?.maxTokenLifetimeDays === "number") setLimits(data);
			})
			// The token list reports access and load errors; without limits the panel is hidden.
			.catch(() => {});
	}, [workspaceSlug]);

	return [limits, setLimits] as const;
}

export default function TokenManager({ workspaceSlug: propWorkspaceSlug }: Props) {
	const workspaceSlug = resolveWorkspaceSlug(propWorkspaceSlug);
	const [tokens, setTokens] = useState<ApiToken[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [forbidden, setForbidden] = useState(false);

	const { mcpCommandTemplate, mcpUrl } = useWorkspaceMcpMeta(workspaceSlug);
	const [limits, setLimits] = useCredentialLimits(workspaceSlug);

	const [showCreate, setShowCreate] = useState(false);
	const [createName, setCreateName] = useState("");
	const [createScope, setCreateScope] = useState<TokenScope>("readwrite");
	const [createExpiry, setCreateExpiry] = useState("");
	const [creating, setCreating] = useState(false);
	const [createError, setCreateError] = useState<string | null>(null);
	const [newToken, setNewToken] = useState<NewTokenResult | null>(null);

	const [revokeId, setRevokeId] = useState<string | null>(null);
	const [revoking, setRevoking] = useState(false);
	const [revokeError, setRevokeError] = useState<string | null>(null);

	const nameInputRef = useRef<HTMLInputElement>(null);

	const fetchTokens = useCallback(async () => {
		if (!workspaceSlug) return;
		await fetchTokensRequest(workspaceSlug, { setLoading, setError, setForbidden, setTokens });
	}, [workspaceSlug]);

	useEffect(() => {
		fetchTokens();
	}, [fetchTokens]);

	// Lapse dates follow the period. Not fetchTokens: its spinner would unmount the form.
	function handleLimitsSaved(next: CredentialLimits) {
		setLimits(next);
		apiFetch<ApiToken[]>(`/api/workspaces/${workspaceSlug}/tokens`, { workspaceSlug })
			.then((data) => setTokens(Array.isArray(data) ? data : []))
			.catch((e) => setError(String(e)));
	}

	function openCreate() {
		setShowCreate(true);
		setCreateName("");
		setCreateScope("readwrite");
		setCreateExpiry("");
		setCreateError(null);
		setNewToken(null);
		setTimeout(() => nameInputRef.current?.focus(), 0);
	}

	function closeCreate() {
		setShowCreate(false);
		setNewToken(null);
		setCreateError(null);
	}

	function handleCreate(e: Event) {
		e.preventDefault();
		performCreate(
			{
				workspaceSlug,
				name: createName,
				scope: createScope,
				expiryDays: createExpiry,
				maxDays: limits?.maxTokenLifetimeDays,
			},
			{ setCreating, setCreateError, setNewToken },
			fetchTokens
		);
	}

	function handleRevoke(id: string) {
		performRevoke(workspaceSlug, id, { setRevoking, setRevokeError, setRevokeId }, fetchTokens);
	}

	if (!workspaceSlug) {
		return <p class="text-text-muted">No workspace configured.</p>;
	}

	if (loading) return <Loading text="Loading tokens…" />;

	if (forbidden) {
		return (
			<div class="p-4 bg-surface border border-border rounded-md text-text-muted">
				<strong>Access denied.</strong> Only workspace owners and admins can manage API tokens.
			</div>
		);
	}

	if (error) {
		return <FormError>Failed to load tokens: {error}</FormError>;
	}

	return (
		<>
			<ConfirmDialog
				open={revokeId !== null}
				title="Revoke token?"
				confirmLabel={revoking ? "…" : "Yes"}
				cancelLabel="No"
				busy={revoking}
				onConfirm={() => revokeId && handleRevoke(revokeId)}
				onCancel={() => setRevokeId(null)}
			>
				Revoke “{tokens.find((t) => t.id === revokeId)?.name}”? Anything using it stops working.
				{revokeError && <FormError class="mt-2">{revokeError}</FormError>}
			</ConfirmDialog>
			<TokenManagerContent
				tokens={tokens}
				showCreate={showCreate}
				openCreate={openCreate}
				newToken={newToken}
				mcpCommandTemplate={mcpCommandTemplate}
				mcpUrl={mcpUrl}
				workspaceSlug={workspaceSlug}
				nameInputRef={nameInputRef}
				createName={createName}
				setCreateName={setCreateName}
				createScope={createScope}
				setCreateScope={setCreateScope}
				createExpiry={createExpiry}
				setCreateExpiry={setCreateExpiry}
				createError={createError}
				creating={creating}
				onSubmit={handleCreate}
				closeCreate={closeCreate}
				limits={limits}
				onLimitsSaved={handleLimitsSaved}
				onSelectRevoke={(id) => {
					setRevokeId(id);
					setRevokeError(null);
				}}
			/>
		</>
	);
}
