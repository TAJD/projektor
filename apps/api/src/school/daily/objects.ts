// Durable Objects for the school daily. Exported by the fork's deploy entry (deploy/laminar/entry.ts),
// not by the upstream app, so upstream's wrangler.toml and tests are untouched.
import { DurableObject } from "cloudflare:workers";
import { AiBudgetStore } from "./budget";

/** The daily's Workers AI budget per day. One for the deployment; called by RPC from the Worker only. */
export class SchoolAiBudget extends DurableObject {
	private store = new AiBudgetStore(this.ctx.storage);
	reserve(day: string, estimate: number) {
		return this.store.reserve(day, estimate);
	}
	settle(day: string, estimate: number, actual: number) {
		return this.store.settle(day, estimate, actual);
	}
}

/**
 * The live room of one workspace's daily: the classroom mic and the other open screens meet here.
 * Filled in by the classroom-mic change; until then it answers nothing.
 */
export class SchoolDailyLive extends DurableObject {
	async fetch(): Promise<Response> {
		return new Response(null, { status: 404 });
	}
}
