import { formatDateTime } from "../lib/date";
import { ApiError } from "./api-client";

export type AccessRequestRole = "viewer" | "member" | "admin" | "owner";

export const ACCESS_REQUEST_ROLES: readonly AccessRequestRole[] = [
	"viewer",
	"member",
	"admin",
	"owner",
];

export const ACCESS_REQUEST_ROLE_LABELS: Record<AccessRequestRole, string> = {
	viewer: "Viewer",
	member: "Member",
	admin: "Admin",
	owner: "Owner",
};

export interface AccessRequestRow {
	id: string;
	workspaceId?: string;
	userId?: string;
	email: string;
	name: string | null;
	avatarUrl?: string | null;
	status?: string;
	message: string | null;
	createdAt: number;
	reviewedBy?: string | null;
	reviewedAt?: number | null;
	assignedRole?: AccessRequestRole | null;
	previouslyRemovedAt?: number | null;
}

export interface AccessRequestPage {
	items: AccessRequestRow[];
	nextCursor: string | null;
}

export interface AccessRequestCountResponse {
	count: number;
}

export interface MyAccessRequestResponse {
	request: RequestAccessResponse | null;
}

export interface RequestAccessResponse {
	id: string;
	workspaceId: string;
	workspaceSlug: string;
	userId: string;
	status: "pending";
	message: string | null;
	createdAt: number;
}

export const ACCESS_REQUESTS_CHANGED_EVENT = "projektor:access-requests-changed";
export const ACCESS_REQUESTS_PAGE_SIZE = 100;

export function listAccessRequestsPath(workspaceSlug: string, cursor?: string | null): string {
	const params = new URLSearchParams({
		status: "pending",
		limit: String(ACCESS_REQUESTS_PAGE_SIZE),
	});
	if (cursor) params.set("cursor", cursor);
	return `/api/workspaces/${encodeURIComponent(workspaceSlug)}/access-requests?${params.toString()}`;
}

export function accessRequestCountPath(workspaceSlug: string): string {
	return `/api/workspaces/${encodeURIComponent(workspaceSlug)}/access-requests/count`;
}

export function myAccessRequestPath(workspaceSlug: string): string {
	return `/api/access-requests/mine?workspaceSlug=${encodeURIComponent(workspaceSlug)}`;
}

export function announceAccessRequestsChanged(): void {
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(ACCESS_REQUESTS_CHANGED_EVENT));
	}
}

export function requestDisplayName(request: Pick<AccessRequestRow, "name" | "email">): string {
	return request.name?.trim() || request.email;
}

export function accessRequestRoleLabel(role: string): string {
	return ACCESS_REQUEST_ROLE_LABELS[role as AccessRequestRole] ?? role;
}

export function isAlreadyPendingError(error: unknown): boolean {
	return error instanceof ApiError && error.status === 409 && /already pending/i.test(error.detail);
}

function retryAtFrom(error: ApiError): number | null {
	const value = error.details?.retryAt;
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function describeRequesterError(error: unknown, workspaceSlug: string): string {
	if (!(error instanceof ApiError)) {
		return error instanceof Error ? error.message : "Could not send the request.";
	}
	if (error.status === 404) {
		return `No workspace found for "${workspaceSlug}". Check the slug and try again.`;
	}
	if (error.status === 403) {
		return "You can't request access to this workspace from this session.";
	}
	if (error.status === 409) {
		const retryAt = retryAtFrom(error);
		if (retryAt) {
			return `This workspace recently rejected your request. You can request access again after ${formatDateTime(retryAt)}.`;
		}
		if (/already pending/i.test(error.detail)) {
			return "You already have a pending request for this workspace.";
		}
		if (/already a member/i.test(error.detail)) {
			return "You're already a member of this workspace.";
		}
		return error.detail || "That request conflicts with the workspace's current state.";
	}
	return error.detail || `Could not send the request (${error.status}).`;
}

export function describeOwnerError(error: unknown): string {
	if (!(error instanceof ApiError)) {
		return error instanceof Error ? error.message : "The action failed.";
	}
	if (error.status === 403) return "Only workspace owners can review access requests.";
	if (error.status === 404) return "That access request no longer exists.";
	return error.detail || `The action failed (${error.status}).`;
}
