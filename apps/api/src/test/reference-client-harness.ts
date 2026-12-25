// Test-only wrappers around the real reference-client transport. Resources and tools
// still go to the real `/mcp/{workspaceId}` route; these hooks only simulate delivery
// problems (notifications, disconnects, races, a capped/failed list_comments page).

import type {
	ReferenceMcpTransport,
	ReferenceSubscription,
	ReferenceSubscriptionEvent,
} from "./reference-client";

export interface ReferenceClientHarnessHooks {
	/** Use the real subscriptions/listen SSE stream instead of the in-memory fake. */
	useRealSubscription?: boolean;
	/** URIs the fake stream acknowledges; defaults to everything requested. */
	fakeAcceptedUris?: (requested: string[]) => string[];
	listenError?: Error | null;
	beforeReadResource?: (uri: string, callIndex: number) => void | Promise<void>;
	afterReadResource?: (
		uri: string,
		payload: Record<string, unknown>,
		callIndex: number
	) => void | Promise<void>;
	failReadResource?: (uri: string, callIndex: number) => Error | null;
	beforeTool?: (
		name: string,
		args: Record<string, unknown>,
		callIndex: number
	) => void | Promise<void>;
	afterTool?: (
		name: string,
		args: Record<string, unknown>,
		result: Record<string, unknown>,
		callIndex: number
	) => void | Promise<void>;
	/** Return a replacement result (or mutate `result` and return undefined). */
	transformToolResult?: (
		name: string,
		args: Record<string, unknown>,
		result: Record<string, unknown>,
		callIndex: number
	) => Record<string, unknown> | undefined;
}

export class FakeReferenceSubscription implements ReferenceSubscription {
	readonly acceptedUris: string[];
	closed = false;
	private readonly queue: ReferenceSubscriptionEvent[] = [];
	private waiter: ((event: ReferenceSubscriptionEvent) => void) | null = null;

	constructor(acceptedUris: string[]) {
		this.acceptedUris = [...acceptedUris];
	}

	pushUpdated(uri: string): void {
		const event: ReferenceSubscriptionEvent = { type: "updated", uri };
		if (this.waiter) {
			const resolve = this.waiter;
			this.waiter = null;
			resolve(event);
		} else {
			this.queue.push(event);
		}
	}

	pushComplete(): void {
		const event: ReferenceSubscriptionEvent = { type: "complete" };
		if (this.waiter) {
			const resolve = this.waiter;
			this.waiter = null;
			resolve(event);
		} else {
			this.queue.push(event);
		}
	}

	async nextNotification(): Promise<ReferenceSubscriptionEvent> {
		const queued = this.queue.shift();
		if (queued) return queued;
		if (this.closed) return { type: "complete" };
		return new Promise((resolve) => {
			this.waiter = resolve;
		});
	}

	async close(): Promise<void> {
		this.closed = true;
		const resolve = this.waiter;
		this.waiter = null;
		resolve?.({ type: "complete" });
	}
}

class LoggedSubscription implements ReferenceSubscription {
	constructor(
		private readonly inner: ReferenceSubscription,
		private readonly events: string[]
	) {}

	get acceptedUris(): string[] {
		return this.inner.acceptedUris;
	}

	nextNotification(): Promise<ReferenceSubscriptionEvent> {
		return this.inner.nextNotification();
	}

	async close(): Promise<void> {
		this.events.push("close");
		await this.inner.close();
	}
}

export class ReferenceClientHarness implements ReferenceMcpTransport {
	readonly hooks: ReferenceClientHarnessHooks;
	readonly readCalls: string[] = [];
	readonly toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
	readonly subscriptionCalls: string[][] = [];
	readonly fakeSubscriptions: FakeReferenceSubscription[] = [];
	readonly events: string[] = [];
	private readonly readCountsByUri = new Map<string, number>();

	constructor(
		private readonly real: ReferenceMcpTransport,
		hooks: ReferenceClientHarnessHooks = {}
	) {
		this.hooks = hooks;
	}

	/** Number of MCP resource/tool requests made through this harness. */
	mcpCallCount(): number {
		return this.readCalls.length + this.toolCalls.length;
	}

	toolCallNames(): string[] {
		return this.toolCalls.map((call) => call.name);
	}

	async readResource(uri: string): Promise<Record<string, unknown>> {
		const callIndex = this.readCountsByUri.get(uri) ?? 0;
		this.readCountsByUri.set(uri, callIndex + 1);
		this.readCalls.push(uri);
		this.events.push(`read:${uri}`);
		const failure = this.hooks.failReadResource?.(uri, callIndex);
		if (failure) throw failure;
		await this.hooks.beforeReadResource?.(uri, callIndex);
		const payload = await this.real.readResource(uri);
		await this.hooks.afterReadResource?.(uri, payload, callIndex);
		return payload;
	}

	async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
		const callIndex = this.toolCalls.length;
		this.toolCalls.push({ name, args: { ...args } });
		this.events.push(`tool:${name}`);
		await this.hooks.beforeTool?.(name, args, callIndex);
		let result = await this.real.callTool(name, args);
		const replacement = this.hooks.transformToolResult?.(name, args, result, callIndex);
		if (replacement !== undefined) result = replacement;
		await this.hooks.afterTool?.(name, args, result, callIndex);
		return result;
	}

	async openSubscription(uris: string[]): Promise<ReferenceSubscription> {
		this.subscriptionCalls.push([...uris]);
		this.events.push("subscribe");
		if (this.hooks.listenError) throw this.hooks.listenError;
		if (this.hooks.useRealSubscription) {
			const session = await this.real.openSubscription(uris);
			this.events.push(`ack:${session.acceptedUris.length}`);
			return new LoggedSubscription(session, this.events);
		}
		const accepted = this.hooks.fakeAcceptedUris ? this.hooks.fakeAcceptedUris(uris) : [...uris];
		this.events.push(`ack:${accepted.length}`);
		const fake = new FakeReferenceSubscription(accepted);
		this.fakeSubscriptions.push(fake);
		return new LoggedSubscription(fake, this.events);
	}
}
