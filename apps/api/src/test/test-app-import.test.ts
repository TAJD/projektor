import { env, SELF } from "cloudflare:test";
import { expect, it } from "vitest";

type WorkerState = { rpc: Record<string, unknown> };

it("requests do not wait on the main vitest process, which every test file shares", async () => {
	const request = async () => {
		await SELF.fetch("http://localhost/api/workspaces");
		const limiter = env.RATE_LIMITER;
		await limiter?.get(limiter.idFromName(crypto.randomUUID())).increment(60, 0);
	};
	await request();

	const state = (globalThis as unknown as { __vitest_worker__: WorkerState }).__vitest_worker__;
	const { rpc } = state;
	const asked: PropertyKey[] = [];
	state.rpc = new Proxy(rpc, {
		get(target, name) {
			asked.push(name);
			return Reflect.get(target, name);
		},
	});
	try {
		await request();
	} finally {
		state.rpc = rpc;
	}
	expect(asked.filter((name) => name === "resolve" || name === "fetch")).toEqual([]);
});
