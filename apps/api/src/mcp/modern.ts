// The MCP 2026-07-28 "modern" era carries protocol version, client identity and
// capabilities in every request's `_meta` instead of an initialize handshake, and
// mirrors them into HTTP headers. Projektor keeps serving the 2025-11-25 initialize
// path unchanged; these helpers add the modern path beside it.

export const MODERN_PROTOCOL_VERSION = "2026-07-28";
export const MODERN_SUPPORTED_VERSIONS = [MODERN_PROTOCOL_VERSION];
export const LEGACY_PROTOCOL_VERSION = "2025-11-25";

const LEGACY_VERSIONS = new Set([
	"2024-11-05",
	"2025-03-26",
	"2025-06-18",
	LEGACY_PROTOCOL_VERSION,
]);

const PROTOCOL_VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const CLIENT_INFO_KEY = "io.modelcontextprotocol/clientInfo";

export interface ModernMeta {
	protocolVersion: string;
	clientCapabilities: unknown;
}

export interface ModernRequest {
	meta: ModernMeta;
	method: string;
}

export interface ModernValidationFailure {
	status: 200 | 400 | 404;
	code: number;
	message: string;
	data?: unknown;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function metaObject(params: unknown): Record<string, unknown> | undefined {
	if (!isPlainObject(params)) return undefined;
	return isPlainObject(params._meta) ? params._meta : undefined;
}

/**
 * Decide whether a request uses the modern per-request metadata era. A request
 * carrying any `io.modelcontextprotocol/*` protocol field is modern even when its
 * version is unsupported (so we can answer with UnsupportedProtocolVersionError), as
 * is a modern `MCP-Protocol-Version` header. Requests that only use the legacy
 * initialize protocol (including a legacy version header) stay on the legacy path.
 */
export function isModernRequest(
	body: { method: string; params?: unknown },
	headerVersion: string | undefined
): boolean {
	const meta = metaObject(body.params);
	if (meta) {
		if (
			PROTOCOL_VERSION_KEY in meta ||
			CLIENT_CAPABILITIES_KEY in meta ||
			CLIENT_INFO_KEY in meta
		) {
			return true;
		}
	}
	if (headerVersion && !LEGACY_VERSIONS.has(headerVersion)) return true;
	return false;
}

function decodeHeaderValue(raw: string): string {
	if (raw.startsWith("=?base64?") && raw.endsWith("?=")) {
		const encoded = raw.slice("=?base64?".length, -"?=".length);
		try {
			const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
			return new TextDecoder().decode(bytes);
		} catch {
			return raw;
		}
	}
	return raw;
}

function headerMismatch(message: string): ModernValidationFailure {
	return { status: 400, code: -32020, message: `Header mismatch: ${message}` };
}

function invalidParams(message: string): ModernValidationFailure {
	return { status: 400, code: -32602, message: `Invalid params: ${message}` };
}

/**
 * Validate the modern request metadata and mirrored HTTP headers. The request must
 * carry `_meta.io.modelcontextprotocol/protocolVersion` and `clientCapabilities`,
 * matching `MCP-Protocol-Version`, `Mcp-Method`, and — for the name-addressed methods
 * — `Mcp-Name`. Returns the validated request or the JSON-RPC error to return.
 */
export function validateModernRequest(
	body: { method: string; params?: unknown },
	headers: Headers
): { ok: true; request: ModernRequest } | { ok: false; failure: ModernValidationFailure } {
	const meta = metaObject(body.params);
	if (!meta || typeof meta[PROTOCOL_VERSION_KEY] !== "string") {
		return {
			ok: false,
			failure: invalidParams(
				`params._meta.${PROTOCOL_VERSION_KEY} is required and must be a string`
			),
		};
	}
	if (!(CLIENT_CAPABILITIES_KEY in meta) || !isPlainObject(meta[CLIENT_CAPABILITIES_KEY])) {
		return {
			ok: false,
			failure: invalidParams(
				`params._meta.${CLIENT_CAPABILITIES_KEY} is required and must be an object`
			),
		};
	}
	const protocolVersion = meta[PROTOCOL_VERSION_KEY] as string;
	const headerVersion = headers.get("MCP-Protocol-Version");
	if (!headerVersion) {
		return {
			ok: false,
			failure: headerMismatch("MCP-Protocol-Version header is required"),
		};
	}
	if (headerVersion !== protocolVersion) {
		return {
			ok: false,
			failure: headerMismatch(
				`MCP-Protocol-Version header value '${headerVersion}' does not match body value '${protocolVersion}'`
			),
		};
	}
	if (!MODERN_SUPPORTED_VERSIONS.includes(protocolVersion)) {
		return {
			ok: false,
			failure: {
				status: 400,
				code: -32022,
				message: "Unsupported protocol version",
				data: {
					supported: MODERN_SUPPORTED_VERSIONS,
					requested: protocolVersion,
				},
			},
		};
	}
	const methodHeader = headers.get("Mcp-Method");
	if (!methodHeader) {
		return {
			ok: false,
			failure: headerMismatch("Mcp-Method header is required"),
		};
	}
	if (methodHeader !== body.method) {
		return {
			ok: false,
			failure: headerMismatch(
				`Mcp-Method header value '${methodHeader}' does not match body value '${body.method}'`
			),
		};
	}

	const nameField =
		body.method === "resources/read"
			? "uri"
			: body.method === "tools/call" || body.method === "prompts/get"
				? "name"
				: undefined;
	if (nameField) {
		const params = isPlainObject(body.params) ? body.params : {};
		const bodyName = params[nameField];
		if (typeof bodyName !== "string") {
			return {
				ok: false,
				failure: invalidParams(`params.${nameField} is required and must be a string`),
			};
		}
		const nameHeader = headers.get("Mcp-Name");
		if (!nameHeader) {
			return {
				ok: false,
				failure: headerMismatch("Mcp-Name header is required"),
			};
		}
		if (decodeHeaderValue(nameHeader) !== bodyName) {
			return {
				ok: false,
				failure: headerMismatch(`Mcp-Name header does not match body value '${bodyName}'`),
			};
		}
	}

	return {
		ok: true,
		request: {
			meta: {
				protocolVersion,
				clientCapabilities: meta[CLIENT_CAPABILITIES_KEY],
			},
			method: body.method,
		},
	};
}

/** Wrap a method result with the modern resultType and server identity `_meta`. */
export function modernResult(
	result: Record<string, unknown>,
	serverVersion: string
): Record<string, unknown> {
	const existingMeta = isPlainObject(result._meta) ? result._meta : {};
	return {
		resultType: "complete",
		...result,
		_meta: {
			...existingMeta,
			"io.modelcontextprotocol/serverInfo": {
				name: "projektor",
				version: serverVersion,
			},
		},
	};
}

/** Build the modern error response body. */
export function modernErrorBody(id: unknown, failure: ModernValidationFailure) {
	return {
		jsonrpc: "2.0" as const,
		id: id ?? null,
		error: {
			code: failure.code,
			message: failure.message,
			...(failure.data === undefined ? {} : { data: failure.data }),
		},
	};
}
