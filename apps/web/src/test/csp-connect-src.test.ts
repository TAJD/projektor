import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Regression guard for the generated CSP (apps/web/scripts/gen-csp-headers.mjs).
//
// The live view opens a same-origin WebSocket, which connect-src 'self' is meant to allow.
// WebKit has historically not matched wss: under 'self', but widening the directive
// (ws:, wss:, * or an explicit host list) would let injected content exfiltrate data to
// any origin. Keep connect-src strictly same-origin; the realtime client caps reconnect
// loops separately and tolerates the WebKit gap rather than widening the policy.
const scriptSource = readFileSync(join(__dirname, "../../scripts/gen-csp-headers.mjs"), "utf-8");

function connectDirectives(source: string): string[] {
	return source
		.split("\n")
		.map((line) => line.trim())
		.filter(
			(line) => line.includes("connect-src") && !line.startsWith("//") && !line.startsWith("*")
		)
		.flatMap((line) => {
			const inner = line.match(/^["'`](.*)["'`],?$/)?.[1];
			return inner ? [inner] : [line];
		});
}

describe("generated CSP — connect-src stays same-origin", () => {
	it("keeps connect-src 'self' as the only connect-src directive", () => {
		expect(connectDirectives(scriptSource)).toEqual(["connect-src 'self'"]);
	});

	it("never widens connect-src to WebSocket schemes, a wildcard or extra hosts", () => {
		const policyLine = connectDirectives(scriptSource).join(" ");
		expect(policyLine).not.toMatch(/\b(?:ws|wss):/);
		expect(policyLine).not.toMatch(/\*/);
		expect(policyLine).not.toMatch(/https?:|https?:\/\//);
	});
});
