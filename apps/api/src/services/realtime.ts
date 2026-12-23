import type { RealtimeEvent } from "@projektor/types";
import type { ServiceCtx } from "./types";

export type EventInput = Omit<RealtimeEvent, "workspaceId" | "timestamp">;

/**
 * Sends a request to the workspace's Durable Object hub. A no-op without WORKSPACE_HUB
 * (e.g. 1-click or free-tier deployments), and a hub failure never fails the caller.
 */
type HubCtx = Pick<ServiceCtx, "workspaceHub" | "workspaceId" | "waitUntil">;

async function postToHub(ctx: HubCtx, path: string, init: RequestInit): Promise<void> {
	if (!ctx.workspaceHub) return;

	try {
		const stub = ctx.workspaceHub.get(ctx.workspaceHub.idFromName(ctx.workspaceId));
		const sendPromise = stub.fetch(`http://do${path}`, init).catch(() => {
			// Prevent hub errors from affecting the calling service
		});

		if (ctx.waitUntil) {
			ctx.waitUntil(sendPromise);
		} else {
			await sendPromise;
		}
	} catch {
		// Durable Object dispatch failed or unavailable; swallow silently to preserve DB write integrity
	}
}

/** Dispatches a realtime event to the workspace's hub. */
export async function broadcastWorkspaceEvent(ctx: ServiceCtx, event: EventInput): Promise<void> {
	const fullEvent: RealtimeEvent = {
		...event,
		workspaceId: ctx.workspaceId,
		timestamp: Math.floor(Date.now() / 1000),
	};
	await postToHub(ctx, "/broadcast", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(fullEvent),
	});
}

/** Call after any write that can reduce someone's access, so open sockets re-read it. */
export async function revalidateRealtimeAccess(ctx: HubCtx): Promise<void> {
	await postToHub(ctx, "/revalidate", { method: "POST" });
}
