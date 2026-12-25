// Test-local, caller-driven host loop for the reference client.
//
// The connection guide documents this contract: the reference client itself has no timer.
// A host owns a timer set from each decision's nextCheckAt, feeds subscription
// notifications into client.notify(), and lets one reconciliation finish before the next
// one starts. This loop shows that whole contract in one place:
//  - subscribe once and do the fresh read (client.subscribe());
//  - schedule the next reconciliation at decision.evidence.nextCheckAt;
//  - coalesce a timer tick that fires while a reconciliation is already running;
//  - a notification arriving during a read dirties the pass; client.reconcile re-reads
//    internally, so the loop never runs two reconciliations concurrently;
//  - keep polling when the hub is unavailable, accepts only part of the URIs, or the
//    stream ends;
//  - stop on a stop decision, close the subscription and clear the timer; start() can
//    resume safely from the same persisted client state.

import type {
	ReferenceClient,
	ReferenceDecision,
	ReferenceSubscription,
	ReferenceSubscriptionEvent,
} from "./reference-client";

export interface ReferenceClientHostLoopScheduler {
	now(): number;
	setTimer(callback: () => void, delayMs: number): unknown;
	clearTimer(handle: unknown): void;
}

export interface ReferenceClientHostLoopOptions {
	scheduler?: Partial<ReferenceClientHostLoopScheduler>;
	onDecision?: (decision: ReferenceDecision) => void;
}

interface DecisionWaiter {
	predicate: (decision: ReferenceDecision) => boolean;
	resolve: (decision: ReferenceDecision) => void;
}

const defaultScheduler: ReferenceClientHostLoopScheduler = {
	now: () => Date.now(),
	setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
	clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class ReferenceClientHostLoop {
	readonly decisions: ReferenceDecision[] = [];
	/** Loop-driven reconciliations after start(); the initial subscribe read is not counted. */
	reconcileCount = 0;
	lastError: unknown = null;
	private readonly scheduler: ReferenceClientHostLoopScheduler;
	private readonly onDecision?: (decision: ReferenceDecision) => void;
	private readonly waiters = new Set<DecisionWaiter>();
	private readonly stopWaiters = new Set<() => void>();
	private running = false;
	private timer: unknown = null;
	private timerScheduled = false;
	private inFlight: Promise<void> | null = null;
	private subscription: ReferenceSubscription | null = null;
	private stopTask: Promise<void> | null = null;

	constructor(
		private readonly client: ReferenceClient,
		options: ReferenceClientHostLoopOptions = {}
	) {
		this.scheduler = { ...defaultScheduler, ...(options.scheduler ?? {}) };
		this.onDecision = options.onDecision;
	}

	get isRunning(): boolean {
		return this.running;
	}

	get subscriptionSession(): ReferenceSubscription | null {
		return this.subscription;
	}

	get lastDecision(): ReferenceDecision | null {
		return this.decisions[this.decisions.length - 1] ?? null;
	}

	/** Subscribe, reconcile fresh after the acknowledgement, and start the timer. */
	async start(): Promise<ReferenceDecision> {
		if (this.running) throw new Error("reference host loop is already running");
		if (this.stopTask) await this.stopTask;
		this.stopTask = null;
		this.lastError = null;
		this.running = true;
		let decision: ReferenceDecision;
		try {
			const subscribed = await this.client.subscribe();
			decision = subscribed.decision;
			if (!this.running) return decision;
			this.subscription = subscribed.session;
			if (subscribed.session) void this.pumpNotifications(subscribed.session);
		} catch (error) {
			this.running = false;
			this.lastError = error;
			throw error;
		}
		this.publish(decision, true);
		return decision;
	}

	/** Stop the loop, clear its timer, close the subscription, and wait for in-flight work. */
	async stop(): Promise<void> {
		const task = this.beginStop();
		if (task) await task;
		if (this.inFlight) await this.inFlight.catch(() => undefined);
	}

	waitForStop(timeoutMs = 5_000): Promise<void> {
		if (!this.running) {
			return this.stopTask ? this.stopTask : Promise.resolve();
		}
		return new Promise((resolve, reject) => {
			let timeout: ReturnType<typeof setTimeout> | undefined;
			const done = () => {
				if (timeout !== undefined) clearTimeout(timeout);
				resolve();
			};
			this.stopWaiters.add(done);
			timeout = setTimeout(() => {
				this.stopWaiters.delete(done);
				reject(new Error("timed out waiting for the reference host loop to stop"));
			}, timeoutMs);
		});
	}

	waitForDecision(
		predicate: (decision: ReferenceDecision) => boolean,
		timeoutMs = 5_000
	): Promise<ReferenceDecision> {
		const existing = this.decisions.find(predicate);
		if (existing) return Promise.resolve(existing);
		return new Promise((resolve, reject) => {
			let timeout: ReturnType<typeof setTimeout> | undefined;
			const waiter: DecisionWaiter = {
				predicate,
				resolve: (decision) => {
					if (timeout !== undefined) clearTimeout(timeout);
					resolve(decision);
				},
			};
			timeout = setTimeout(() => {
				this.waiters.delete(waiter);
				reject(new Error("timed out waiting for a reference client decision"));
			}, timeoutMs);
			this.waiters.add(waiter);
		});
	}

	private beginStop(): Promise<void> {
		if (!this.running && this.stopTask) return this.stopTask;
		this.running = false;
		this.clearTimer();
		const session = this.subscription;
		this.subscription = null;
		this.stopTask = (async () => {
			if (session) {
				try {
					await session.close();
				} catch {
					// The stream may already have ended.
				}
			}
			for (const resolve of this.stopWaiters) resolve();
			this.stopWaiters.clear();
		})();
		return this.stopTask;
	}

	private publish(decision: ReferenceDecision, schedule: boolean): void {
		if (!this.running) return;
		this.decisions.push(decision);
		this.onDecision?.(decision);
		for (const waiter of [...this.waiters]) {
			if (!waiter.predicate(decision)) continue;
			this.waiters.delete(waiter);
			waiter.resolve(decision);
		}
		if (decision.kind === "stop") {
			void this.beginStop();
			return;
		}
		if (schedule) this.scheduleFrom(decision);
	}

	private scheduleFrom(decision: ReferenceDecision): void {
		this.clearTimer();
		const nextCheckAt = decision.evidence.nextCheckAt;
		if (nextCheckAt === null) return;
		const delayMs = Math.max(0, nextCheckAt - this.scheduler.now());
		this.timerScheduled = true;
		this.timer = this.scheduler.setTimer(() => {
			this.timerScheduled = false;
			this.timer = null;
			void this.reconcileFor("timer");
		}, delayMs);
	}

	private clearTimer(): void {
		if (!this.timerScheduled) return;
		this.scheduler.clearTimer(this.timer);
		this.timerScheduled = false;
		this.timer = null;
	}

	private async pumpNotifications(session: ReferenceSubscription): Promise<void> {
		while (this.running && this.subscription === session) {
			let event: ReferenceSubscriptionEvent;
			try {
				event = await session.nextNotification();
			} catch {
				if (this.subscription === session) this.subscription = null;
				return;
			}
			if (!this.running || this.subscription !== session) return;
			if (event.type === "complete") {
				// The stream ended; the safety timer keeps the loop polling.
				this.subscription = null;
				return;
			}
			this.client.notify(event.uri);
			await this.reconcileFor("notification");
		}
	}

	private async reconcileFor(trigger: string): Promise<void> {
		if (!this.running) return;
		if (this.inFlight) {
			await this.inFlight;
			return;
		}
		this.inFlight = this.runLoop(trigger)
			.catch((error) => {
				this.lastError = error;
				void this.beginStop();
			})
			.finally(() => {
				this.inFlight = null;
			});
		await this.inFlight;
	}

	private async runLoop(trigger: string): Promise<void> {
		let nextTrigger = trigger;
		while (this.running) {
			const decision = await this.runOne(nextTrigger);
			if (!decision || !this.running) return;
			if (!this.shouldFollowUp(decision)) return;
			nextTrigger = "notification";
		}
	}

	private async runOne(trigger: string): Promise<ReferenceDecision | null> {
		if (!this.running) return null;
		this.clearTimer();
		this.reconcileCount++;
		const decision = await this.client.reconcile(trigger);
		if (this.running) this.publish(decision, true);
		return decision;
	}

	private shouldFollowUp(decision: ReferenceDecision): boolean {
		if (decision.kind === "stop") return false;
		if (decision.evidence.notification.pendingAfter === 0) return false;
		// A backoff wait already schedules its own retry; do not hot-loop on it.
		if (decision.evidence.retry.delayMs !== null) return false;
		if (decision.reason === "question_boundary_ambiguous") return false;
		return true;
	}
}
