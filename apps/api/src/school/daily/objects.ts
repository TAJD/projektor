// Durable Objects for the school daily. Exported by the fork's deploy entry (deploy/laminar/entry.ts),
// not by the upstream app, so upstream's wrangler.toml and tests are untouched.
import { DurableObject } from "cloudflare:workers";
import { AiBudgetStore } from "./budget";
import { DailyLiveHub, type LiveSocket } from "./live-hub";
import { DailySheetQueue, type SheetResult, type SheetRowInput } from "./sheet";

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
 * The live room of one workspace's daily: the screen running the daily, the other open screens and
 * the classroom mic meet here (hibernating WebSockets). Captions and heard words pass through only.
 * The instance named "daily-sheet" also keeps the requests for the school's sheet (RPC from the Worker).
 */
export class SchoolDailyLive extends DurableObject {
	private hub = new DailyLiveHub({
		acceptWebSocket: (ws, tags) => this.ctx.acceptWebSocket(ws as unknown as WebSocket, tags),
		getWebSockets: (tag) => this.ctx.getWebSockets(tag) as unknown as LiveSocket[],
		ensureAlarm: async (at) => {
			const current = await this.ctx.storage.getAlarm();
			if (current === null || current > at) await this.ctx.storage.setAlarm(at);
		},
	});
	private sheet = new DailySheetQueue(this.ctx.storage);
	sheetEnqueue(requestId: string, date: string, rows: SheetRowInput[], by: string) {
		return this.sheet.enqueue(requestId, date, rows, by);
	}
	sheetStatus(q: { id?: string; date?: string }) {
		return this.sheet.status(q);
	}
	sheetClaim() {
		return this.sheet.claim();
	}
	sheetFinish(id: string, result: SheetResult) {
		return this.sheet.finish(id, result);
	}
	async fetch(request: Request): Promise<Response> {
		if (new URL(request.url).pathname === "/notify") {
			const { date, payload } = (await request.json()) as {
				date: string | null;
				payload: Record<string, unknown>;
			};
			this.hub.notify(date, payload);
			return new Response(null, { status: 204 });
		}
		return this.hub.accept(request);
	}
	webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
		this.hub.message(ws as unknown as LiveSocket, message);
	}
	webSocketClose(ws: WebSocket) {
		this.hub.close(ws as unknown as LiveSocket);
	}
	webSocketError(ws: WebSocket) {
		this.hub.close(ws as unknown as LiveSocket);
	}
	async alarm() {
		const next = this.hub.alarm();
		if (next) await this.ctx.storage.setAlarm(next);
	}
}
