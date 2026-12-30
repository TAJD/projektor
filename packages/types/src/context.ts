/**
 * PROJ-889: how the caller authenticated, carried on every request context so usage
 * logging, per-operation scope checks and rate limits can key on the credential.
 *
 * - `access`: Cloudflare Access JWT (browser)      - `dev`: local dev bypass
 * - `public`: shared PUBLIC_READ_ONLY viewer        - `oauth`: OAuth grant (connector)
 * - `pk`: workspace API token (`pk_…`)             - `pat`: personal access token
 */
export type AuthMethod = "oauth" | "pk" | "pat" | "access" | "dev" | "public";

export interface AuthInfo {
	kind: "human" | "agent";
	method: AuthMethod;
	/** api_tokens.id for pk/pat, the grant id for oauth; absent for sessions. */
	credentialId?: string;
	/** OAuth client id (grants created after PROJ-889 only). */
	clientId?: string;
	/** Token/grant scopes; absent for sessions (governed by role only). */
	scopes?: string[];
}

/**
 * The context every service and MCP tool handler receives (apps/api's ServiceCtx is
 * this type). PROJ-889: MCP calls get the same full context as REST — including
 * waitUntil and the realtime hub — so MCP mutations broadcast like REST ones.
 */
export interface ServiceContext {
	db: D1Database;
	kv: KVNamespace;
	r2: R2Bucket;
	workspaceId: string;
	workspaceSlug?: string;
	workspaceName?: string;
	userId: string;
	role?: Role;
	// PROJ-328: which auth path authenticated this request ("human" = Cloudflare Access
	// JWT / dev bypass, "agent" = Bearer API token or OAuth grant).
	authKind?: "human" | "agent";
	auth?: AuthInfo;
	// Set when the credential (API token or OAuth grant) is confined to one workspace.
	tokenWorkspaceId?: string;
	workspaceHub?: DurableObjectNamespace;
	waitUntil?: (promise: Promise<unknown>) => void;
	// Revokes every OAuth grant this user holds for this workspace.
	revokeUserConnectors?: (
		userId: string,
		onRevoked?: (grant: {
			id: string;
			clientId: string;
			scopes: string[];
			expiresAt?: number;
		}) => Promise<void>
	) => Promise<void>;
	// PROJ-928: parsed, narrowly-typed config tunables a service may need — never the raw
	// worker env. A prior version of this put the whole `env` here, which (since
	// ServiceContext is shared by every service and MCP handler) would have handed
	// every tool secrets and bindings it has no business touching. Each field is parsed
	// once from the real env (see ctxFromHono) and defaults are applied there, not by
	// the reading service.
	config?: {
		fileClaimTtlSeconds?: number;
		activityRetentionDays?: number;
		mcpUsage?: (filter: McpUsageFilter) => Promise<McpUsageRow[]>;
		defaultWorkspaceSlug?: string;
		isDeploymentAdmin?: () => Promise<boolean>;
	};
}

export interface McpUsageFilter {
	since: number;
	until: number;
	tool?: string;
}

export interface McpUsageRow {
	tool: string;
	calls: number;
	errors: number;
	responseBytes: number;
	latencyMs: number;
	errorCodes: Record<string, number>;
}

export type Role = "owner" | "admin" | "member" | "viewer";
