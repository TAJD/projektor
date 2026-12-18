import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { describe, expect, it, vi } from "vitest";
import worker from "../index";
import { NotFoundError } from "../services/errors";

function envThatThrows(thrown: unknown, extra: Record<string, unknown>): Env {
	const stub = { ...env, ...extra } as Record<string, unknown>;
	Object.defineProperty(stub, "RATE_LIMITER", {
		get() {
			throw thrown;
		},
		enumerable: true,
	});
	return stub as unknown as Env;
}

async function call(testEnv: Env) {
	const ctx = createExecutionContext();
	const res = await worker.fetch(new Request("https://example.com/api/health"), testEnv, ctx);
	await waitOnExecutionContext(ctx);
	return res;
}

describe("Flarebell error reporting", () => {
	it("reports an unhandled error once and keeps the JSON 500", async () => {
		const report = vi.fn().mockResolvedValue(undefined);
		const res = await call(envThatThrows(new Error("boom reporting-a"), { FLAREBELL: { report } }));

		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ error: "Internal Server Error" });
		expect(report).toHaveBeenCalledTimes(1);
		expect(report).toHaveBeenCalledWith(
			expect.objectContaining({
				service: "projektor-api",
				route: "/api/health",
				method: "GET",
				status: 500,
				count: 1,
				error: expect.objectContaining({ name: "Error", message: "boom reporting-a" }),
			})
		);
	});

	it("does not report an error that becomes a 4xx", async () => {
		const report = vi.fn().mockResolvedValue(undefined);
		const res = await call(
			envThatThrows(new NotFoundError("Nothing here"), { FLAREBELL: { report } })
		);

		expect(res.status).toBe(404);
		expect(report).not.toHaveBeenCalled();
	});

	it("keeps the JSON 500 when report rejects", async () => {
		const report = vi.fn().mockRejectedValue(new Error("flarebell is down"));
		const res = await call(envThatThrows(new Error("boom reporting-b"), { FLAREBELL: { report } }));

		expect(report).toHaveBeenCalledTimes(1);
		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ error: "Internal Server Error" });
	});

	it("keeps the JSON 500 when the binding is missing", async () => {
		const res = await call(envThatThrows(new Error("boom reporting-c"), {}));

		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ error: "Internal Server Error" });
	});
});
