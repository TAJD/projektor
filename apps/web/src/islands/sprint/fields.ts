import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "../../utils/api-client";
import { resolveWorkspaceSlug } from "../../utils/workspace";
import type { Member } from "../issue-detail-helpers";

export type FieldType = "text" | "number" | "select" | "date" | "user";

export interface SprintFieldDef {
	id: string;
	projectId: string | null;
	key: string;
	label: string;
	type: FieldType;
	options: string[] | null;
	sprintCount?: number;
}

export interface SprintFieldValue {
	key: string;
	label: string;
	type: string;
	value: string;
}

/** The select-field values sprints are narrowed by, keyed by field key. */
export type SprintChoices = Readonly<Record<string, string>>;

interface WithFields {
	customFields?: readonly SprintFieldValue[];
}

/** The fields a project's sprints have: its own win over workspace ones with the same key. */
export function mergeSprintFields(
	defs: readonly SprintFieldDef[],
	projectId: string
): SprintFieldDef[] {
	const own = new Set(defs.filter((d) => d.projectId === projectId).map((d) => d.key));
	return defs.filter((d) => (!d.projectId ? !own.has(d.key) : d.projectId === projectId));
}

export function selectFields(defs: readonly SprintFieldDef[]): SprintFieldDef[] {
	return defs.filter((d) => d.type === "select" && (d.options?.length ?? 0) > 0);
}

/** Drops choices naming a field or option that doesn't exist. */
export function validChoices(
	choices: SprintChoices,
	fields: readonly SprintFieldDef[]
): SprintChoices {
	const usable = selectFields(fields);
	return Object.fromEntries(
		Object.entries(choices).filter(([key, value]) =>
			usable.some((f) => f.key === key && f.options?.includes(value))
		)
	);
}

export function matchesChoices(sprint: WithFields, choices: SprintChoices): boolean {
	return Object.entries(choices).every(([key, value]) =>
		sprint.customFields?.some((f) => f.key === key && f.value === value)
	);
}

export function sameChoices(a: SprintChoices, b: SprintChoices): boolean {
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

const PARAM = "field.";

export function readChoices(search: string): SprintChoices {
	const out: Record<string, string> = {};
	for (const [name, value] of new URLSearchParams(search)) {
		if (name.startsWith(PARAM) && value) out[name.slice(PARAM.length)] = value;
	}
	return out;
}

export function writeChoices(search: string, choices: SprintChoices): string {
	const params = new URLSearchParams(search);
	for (const name of [...params.keys()]) {
		if (name.startsWith(PARAM)) params.delete(name);
	}
	for (const [key, value] of Object.entries(choices)) params.set(PARAM + key, value);
	return params.toString();
}

export async function fetchSprintFields(
	projectId: string,
	workspaceSlug: string | undefined
): Promise<SprintFieldDef[]> {
	const defs = await apiFetch<SprintFieldDef[]>(
		`/api/custom-fields?appliesTo=sprint&projectId=${encodeURIComponent(projectId)}`,
		{ workspaceSlug }
	);
	return Array.isArray(defs) ? mergeSprintFields(defs, projectId) : [];
}

export interface SprintFieldsState {
	fields: SprintFieldDef[];
	/** True once the request has answered, successfully or not. */
	loaded: boolean;
	failed: boolean;
}

const NOT_LOADED: SprintFieldsState = { fields: [], loaded: false, failed: false };

export function useSprintFields(
	projectId: string | null | undefined,
	workspaceSlug: string | undefined
): SprintFieldsState {
	const [state, setState] = useState({ ...NOT_LOADED, projectId });

	useEffect(() => {
		if (!projectId) return;
		let cancelled = false;
		fetchSprintFields(projectId, workspaceSlug).then(
			(fields) => !cancelled && setState({ fields, loaded: true, failed: false, projectId }),
			() => !cancelled && setState({ fields: [], loaded: true, failed: true, projectId })
		);
		return () => {
			cancelled = true;
		};
	}, [projectId, workspaceSlug]);

	return state.projectId === projectId ? state : NOT_LOADED;
}

/** Workspace members, or null until known. Only fetched when something needs a name. */
export function useMembers(workspaceSlug: string | undefined, needed: boolean): Member[] | null {
	const [members, setMembers] = useState<Member[] | null>(null);

	useEffect(() => {
		if (!needed) return;
		const slug = resolveWorkspaceSlug(workspaceSlug);
		if (!slug) {
			setMembers([]);
			return;
		}
		let cancelled = false;
		apiFetch<{ members?: Member[] }>(`/api/workspaces/${slug}`, { workspaceSlug: slug }).then(
			(data) => !cancelled && setMembers(Array.isArray(data?.members) ? data.members : []),
			() => !cancelled && setMembers([])
		);
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug, needed]);

	return members;
}
