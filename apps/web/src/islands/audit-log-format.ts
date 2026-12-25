export interface AuditEntry {
	id: string;
	createdAt: number;
	entityType: string;
	entityId: string;
	action: string;
	actorId: string | null;
	authorKind: "human" | "agent" | null;
	agentName: string | null;
	diff: unknown;
	entityName: string | null;
	actorName: string | null;
	names: Record<string, string>;
	emails: Record<string, string>;
}

export interface DescribedEntry {
	text: string;
	onBehalfOf: string | null;
	/** Display names are not unique, so people are told apart by email. */
	byEmail: string | null;
	/** Null when the affected person is the one who acted: byEmail already says it. */
	affectedEmail: string | null;
}

type Diff = Record<string, unknown>;

const AUTOMATIC_REASONS: Record<string, string> = {
	admin_list: " because their email is on the admin list",
	auto_join: " because new sign-ins join automatically",
	domain_map: " because their email domain joins this workspace automatically",
	public_viewer: " to give anonymous visitors read-only access",
	bootstrap: " by the development bootstrap",
};

const UNKNOWN_SUBJECTS: Record<string, string> = {
	member: "the member",
	credential: "the credential",
	group: "the group",
	workspace: "the workspace",
	project: "the project",
};

const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

const object = (v: unknown): Diff | null =>
	v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Diff) : null;

function access(scopes: unknown): string {
	const list = Array.isArray(scopes) ? scopes : [scopes];
	const has = (verb: string) =>
		list.some((s) => typeof s === "string" && (s === verb || s.endsWith(`:${verb}`)));
	if (has("write")) return " (read and write)";
	return has("read") ? " (read-only)" : "";
}

interface Parts {
	entry: AuditEntry;
	diff: Diff;
	actor: string;
	/** The actor is the signed-in person themselves, not an agent acting for them. */
	isActor: (userId: unknown) => boolean;
	person: (userId: unknown, email?: unknown) => string;
	project: (projectId: unknown) => string;
}

function tokensHeld(count: unknown): string {
	if (typeof count !== "number" || count < 1) return "";
	const tokens = count === 1 ? "API token that works" : "API tokens that work";
	return `; they already hold ${count} ${tokens} in all of their workspaces`;
}

function member({ entry, diff, actor, isActor, person }: Parts): string | null {
	const subject = person(entry.entityId, diff.email);
	const why = AUTOMATIC_REASONS[text(diff.reason) ?? ""] ?? " automatically";
	const role = text(diff.role);
	const change = object(diff.role);
	const from = text(change?.from);
	const to = text(change?.to);

	if (entry.action === "created" && role) {
		const held = tokensHeld(diff.allWorkspaceTokens);
		if (!entry.actorId) return `${subject} was added as ${role}${why}${held}`;
		if (isActor(entry.entityId)) return `${actor} joined as ${role}${held}`;
		return `${actor} added ${subject} as ${role}${held}`;
	}
	if (entry.action === "updated" && from && to) {
		if (!entry.actorId) return `${subject} was changed from ${from} to ${to}${why}`;
		const whom = isActor(entry.entityId) ? "their own role" : subject;
		return `${actor} changed ${whom} from ${from} to ${to}`;
	}
	if (entry.action === "deleted") {
		const was = role ? ` (was ${role})` : "";
		if (!entry.actorId) return `${subject} was removed${was}${why}`;
		return `${actor} removed ${subject}${was}`;
	}
	return null;
}

function credential({ entry, diff, actor, isActor, person }: Parts): string | null {
	const oauth = diff.type === "oauth";
	if (!oauth && diff.type !== "token") return null;
	const name = text(diff.name) ?? entry.entityName;
	const kind = oauth ? "app" : "API token";
	const what = name ? `the ${kind} ${oauth ? name : `"${name}"`}` : `a deleted ${kind}`;
	const owner = person(diff.userId, diff.email);
	const forOwner = isActor(diff.userId) ? "" : ` for ${owner}`;

	if (entry.action === "created") {
		const verb = oauth ? "connected" : "created";
		const everywhere = diff.allWorkspaces ? ", which works in all of their workspaces" : "";
		return `${actor} ${verb} ${what}${forOwner}${access(diff.scopes)}${everywhere}`;
	}
	if (entry.action !== "deleted") return null;
	if (diff.reason === "client_revoked")
		return `${what.replace(/^./, (c) => c.toUpperCase())} disconnected itself for ${owner}`;
	if (diff.reason === "code_reused") {
		return `Access for ${what} for ${owner} was revoked because its sign-in code was used twice`;
	}
	const everywhere = diff.allWorkspaces ? ", which worked in all of their workspaces" : "";
	return `${actor} ${oauth ? "disconnected" : "revoked"} ${what}${forOwner}${everywhere}`;
}

function group({ entry, diff, actor, person, project }: Parts): string | null {
	// A deleted group has no current name; the rows that created or deleted it kept theirs.
	const name = (entry.action === "updated" ? null : text(diff.name)) ?? entry.entityName;
	const which = name ? `the group "${name}"` : "a deleted group";

	if (entry.action === "created") return `${actor} created ${which}`;
	if (entry.action === "deleted") return `${actor} deleted ${which}`;
	if (entry.action !== "updated") return null;

	if (diff.addedMember) return `${actor} added ${person(diff.addedMember)} to ${which}`;
	if (diff.removedMember) return `${actor} removed ${person(diff.removedMember)} from ${which}`;
	if (diff.removedGrant) {
		return `${actor} removed the access of ${which} to ${project(diff.removedGrant)}`;
	}
	const grant = object(diff.grant);
	if (grant && text(grant.role)) {
		return `${actor} gave ${which} ${grant.role} access to ${project(grant.projectId)}`;
	}
	const renamedTo = text(diff.name);
	const described = "description" in diff;
	if (renamedTo && described) return `${actor} updated the name and description of ${which}`;
	if (renamedTo) return `${actor} renamed a group to "${renamedTo}"`;
	if (described) return `${actor} changed the description of ${which}`;
	return null;
}

function projectGrant({ entry, diff, actor, isActor, person, project }: Parts): string | null {
	const which = project(entry.entityId);
	const grant = object(diff.grant);
	if (grant && text(grant.role)) {
		const whom = isActor(grant.userId) ? "themselves" : person(grant.userId);
		return `${actor} gave ${whom} ${grant.role} access to ${which}`;
	}
	if (diff.revokedGrant) {
		const whose = isActor(diff.revokedGrant) ? "their own" : `${person(diff.revokedGrant)}'s`;
		return `${actor} removed ${whose} direct access to ${which}`;
	}
	return null;
}

const SETTINGS: Record<string, string> = {
	maxTokenLifetimeDays: "the longest token lifetime",
	credentialLapseDays: "the sign-in lapse period",
};

function setting(diff: Diff, actor: string): string | null {
	for (const [key, label] of Object.entries(SETTINGS)) {
		const change = object(diff[key]);
		if (change && typeof change.from === "number" && typeof change.to === "number") {
			return `${actor} changed ${label} from ${change.from} to ${change.to} days`;
		}
	}
	return null;
}

function workspace({ diff, actor, isActor, person }: Parts): string | null {
	if (typeof diff.canCreateProjects !== "boolean") return setting(diff, actor);
	const whom = isActor(diff.userId) ? "themselves" : person(diff.userId);
	return diff.canCreateProjects
		? `${actor} allowed ${whom} to create projects`
		: `${actor} stopped ${whom} from creating projects`;
}

const DESCRIBERS: Record<string, (parts: Parts) => string | null> = {
	member,
	credential,
	group,
	project: projectGrant,
	workspace,
};

function affectedUserId(entry: AuditEntry, diff: Diff): string | null {
	if (entry.entityType === "member") return entry.entityId;
	if (entry.entityType === "group") return text(diff.addedMember) ?? text(diff.removedMember);
	if (entry.entityType === "project") {
		return text(object(diff.grant)?.userId) ?? text(diff.revokedGrant);
	}
	return text(diff.userId);
}

export function describeEntry(entry: AuditEntry): DescribedEntry {
	const agent = entry.authorKind === "agent" ? text(entry.agentName?.trim()) : null;
	const human = entry.actorName || (entry.actorId ? "A deleted user" : "The system");
	const actor = agent ?? human;
	const diff = object(entry.diff) ?? {};
	const parts: Parts = {
		entry,
		diff,
		actor,
		isActor: (userId) => !agent && !!entry.actorId && userId === entry.actorId,
		person: (userId, email) =>
			(typeof userId === "string" ? entry.names[userId] : null) || text(email) || "a deleted user",
		project: (projectId) => {
			const name = typeof projectId === "string" ? entry.names[projectId] : null;
			return name ? `the project "${name}"` : "a deleted project";
		},
	};
	let sentence = DESCRIBERS[entry.entityType]?.(parts);
	if (!sentence) {
		const kind = UNKNOWN_SUBJECTS[entry.entityType];
		const named = entry.entityName ? `"${entry.entityName}"` : null;
		const subject = named ? [kind, named].filter(Boolean).join(" ") : "access settings";
		sentence = `${actor} made a change to ${subject}`;
	}
	const affected = affectedUserId(entry, diff);
	const emailOf = (id: string | null) =>
		id ? (text(entry.emails[id]) ?? (id === affected ? text(diff.email) : null)) : null;
	return {
		text: sentence,
		onBehalfOf: agent ? human : null,
		byEmail: emailOf(entry.actorId),
		affectedEmail: affected === entry.actorId ? null : emailOf(affected),
	};
}
