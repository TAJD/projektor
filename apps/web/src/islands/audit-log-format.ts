import { type MessageKey, t } from "../i18n";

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
type PersonRole = "plain" | "nom" | "acc" | "dat" | "gen" | "poss";
type GroupRole = "acc" | "dat" | "abl" | "gen";
type ProjectRole = "dat" | "loc";

const PERSON_KEYS: Record<PersonRole, { named: MessageKey; deleted: MessageKey }> = {
	plain: { named: "auditLog.person.plain", deleted: "auditLog.person.deletedPlain" },
	nom: { named: "auditLog.person.nom", deleted: "auditLog.person.deletedNom" },
	acc: { named: "auditLog.person.acc", deleted: "auditLog.person.deletedAcc" },
	dat: { named: "auditLog.person.dat", deleted: "auditLog.person.deletedDat" },
	gen: { named: "auditLog.person.gen", deleted: "auditLog.person.deletedGen" },
	poss: { named: "auditLog.person.poss", deleted: "auditLog.person.deletedPoss" },
};

const GROUP_KEYS: Record<GroupRole, { named: MessageKey; deleted: MessageKey }> = {
	acc: { named: "auditLog.group.acc", deleted: "auditLog.group.deletedAcc" },
	dat: { named: "auditLog.group.dat", deleted: "auditLog.group.deletedDat" },
	abl: { named: "auditLog.group.abl", deleted: "auditLog.group.deletedAbl" },
	gen: { named: "auditLog.group.gen", deleted: "auditLog.group.deletedGen" },
};

const PROJECT_KEYS: Record<ProjectRole, { named: MessageKey; deleted: MessageKey }> = {
	dat: { named: "auditLog.project.dat", deleted: "auditLog.project.deletedDat" },
	loc: { named: "auditLog.project.loc", deleted: "auditLog.project.deletedLoc" },
};

const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

const object = (v: unknown): Diff | null =>
	v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Diff) : null;

function access(scopes: unknown): string {
	const list = Array.isArray(scopes) ? scopes : [scopes];
	const has = (verb: string) =>
		list.some((s) => typeof s === "string" && (s === verb || s.endsWith(`:${verb}`)));
	if (has("write")) return t("auditLog.credential.access.readWrite");
	return has("read") ? t("auditLog.credential.access.readOnly") : "";
}

function memberReason(reason: string | null): string {
	switch (reason) {
		case "ownership_taken":
			return t("auditLog.member.reason.ownershipTaken");
		case "admin_list":
			return t("auditLog.member.reason.adminList");
		case "auto_join":
			return t("auditLog.member.reason.autoJoin");
		case "domain_map":
			return t("auditLog.member.reason.domainMap");
		case "public_viewer":
			return t("auditLog.member.reason.publicViewer");
		case "bootstrap":
			return t("auditLog.member.reason.bootstrap");
		default:
			return t("auditLog.member.reason.automatic");
	}
}

function personName(entry: AuditEntry, userId: unknown, email?: unknown): string | null {
	const name = typeof userId === "string" ? entry.names[userId] : null;
	return name || text(email);
}

function personPhrase(
	entry: AuditEntry,
	userId: unknown,
	role: PersonRole,
	email?: unknown
): string {
	const name = personName(entry, userId, email);
	const keys = PERSON_KEYS[role];
	return name ? t(keys.named, { name }) : t(keys.deleted);
}

function projectName(entry: AuditEntry, projectId: unknown): string | null {
	return typeof projectId === "string" ? (entry.names[projectId] ?? null) : null;
}

function projectPhrase(entry: AuditEntry, projectId: unknown, role: ProjectRole): string {
	const name = projectName(entry, projectId);
	const keys = PROJECT_KEYS[role];
	return name ? t(keys.named, { name }) : t(keys.deleted);
}

function groupPhrase(name: string | null, role: GroupRole): string {
	const keys = GROUP_KEYS[role];
	return name ? t(keys.named, { name }) : t(keys.deleted);
}

function entityKindLabel(entityType: string): string | null {
	switch (entityType) {
		case "member":
			return t("auditLog.entity.member");
		case "credential":
			return t("auditLog.entity.credential");
		case "group":
			return t("auditLog.entity.group");
		case "workspace":
			return t("auditLog.entity.workspace");
		case "project":
			return t("auditLog.entity.project");
		default:
			return null;
	}
}

interface Parts {
	entry: AuditEntry;
	diff: Diff;
	actor: string;
	/** The actor is the signed-in person themselves, not an agent acting for them. */
	isActor: (userId: unknown) => boolean;
}

function withTokensHeld(sentence: string, count: unknown): string {
	if (typeof count !== "number" || count < 1) return sentence;
	return t("auditLog.member.withTokensHeld", { sentence, count });
}

function member({ entry, diff, actor, isActor }: Parts): string | null {
	const role = text(diff.role);
	const change = object(diff.role);
	const from = text(change?.from);
	const to = text(change?.to);
	const why = memberReason(text(diff.reason));

	if (entry.action === "created" && role) {
		const held = (sentence: string) => withTokensHeld(sentence, diff.allWorkspaceTokens);
		if (!entry.actorId) {
			return held(
				t("auditLog.member.addedBySystem", {
					person: personPhrase(entry, entry.entityId, "nom", diff.email),
					role,
					why,
				})
			);
		}
		if (isActor(entry.entityId)) return held(t("auditLog.member.joined", { actor, role }));
		return held(
			t("auditLog.member.added", {
				actor,
				person: personPhrase(entry, entry.entityId, "acc", diff.email),
				role,
			})
		);
	}
	if (entry.action === "updated" && from && to) {
		if (!entry.actorId) {
			return t("auditLog.member.changedBySystem", {
				person: personPhrase(entry, entry.entityId, "gen", diff.email),
				from,
				to,
				why,
			});
		}
		if (isActor(entry.entityId)) {
			return t("auditLog.member.changedOwnRole", { actor, from, to });
		}
		return t("auditLog.member.changedRole", {
			actor,
			person: personPhrase(entry, entry.entityId, "gen", diff.email),
			from,
			to,
		});
	}
	if (entry.action === "deleted") {
		if (!entry.actorId) {
			const person = personPhrase(entry, entry.entityId, "nom", diff.email);
			return role
				? t("auditLog.member.removedWithRoleBySystem", { person, role, why })
				: t("auditLog.member.removedBySystem", { person, why });
		}
		const person = personPhrase(entry, entry.entityId, "acc", diff.email);
		return role
			? t("auditLog.member.removedWithRole", { actor, person, role })
			: t("auditLog.member.removed", { actor, person });
	}
	return null;
}

function credential({ entry, diff, actor, isActor }: Parts): string | null {
	const oauth = diff.type === "oauth";
	if (!oauth && diff.type !== "token") return null;
	const name = text(diff.name) ?? entry.entityName;
	const ownerName = personPhrase(entry, diff.userId, "plain", diff.email);
	const owner = isActor(diff.userId)
		? ""
		: t("auditLog.credential.forOwner", { person: ownerName });

	if (entry.action === "created") {
		const accessText = access(diff.scopes);
		let sentence: string;
		if (oauth) {
			sentence = name
				? t("auditLog.credential.app.createdNamed", {
						actor,
						name,
						owner,
						access: accessText,
					})
				: t("auditLog.credential.app.createdDeleted", {
						actor,
						owner,
						access: accessText,
					});
		} else {
			sentence = name
				? t("auditLog.credential.token.createdNamed", {
						actor,
						name,
						owner,
						access: accessText,
					})
				: t("auditLog.credential.token.createdDeleted", {
						actor,
						owner,
						access: accessText,
					});
		}
		return diff.allWorkspaces
			? t("auditLog.credential.worksInAllWorkspaces", { sentence })
			: sentence;
	}
	if (entry.action !== "deleted") return null;
	if (diff.reason === "client_revoked") {
		if (oauth) {
			return name
				? t("auditLog.credential.app.selfRevokedNamed", { name, owner: ownerName })
				: t("auditLog.credential.app.selfRevokedDeleted", { owner: ownerName });
		}
		return name
			? t("auditLog.credential.token.selfRevokedNamed", { name, owner: ownerName })
			: t("auditLog.credential.token.selfRevokedDeleted", { owner: ownerName });
	}
	if (diff.reason === "code_reused") {
		if (oauth) {
			return name
				? t("auditLog.credential.app.codeReusedNamed", { name, owner: ownerName })
				: t("auditLog.credential.app.codeReusedDeleted", { owner: ownerName });
		}
		return name
			? t("auditLog.credential.token.codeReusedNamed", { name, owner: ownerName })
			: t("auditLog.credential.token.codeReusedDeleted", { owner: ownerName });
	}
	let sentence: string;
	if (oauth) {
		sentence = name
			? t("auditLog.credential.app.deletedNamed", { actor, name, owner })
			: t("auditLog.credential.app.deletedDeleted", { actor, owner });
	} else {
		sentence = name
			? t("auditLog.credential.token.deletedNamed", { actor, name, owner })
			: t("auditLog.credential.token.deletedDeleted", { actor, owner });
	}
	return diff.allWorkspaces
		? t("auditLog.credential.workedInAllWorkspaces", { sentence })
		: sentence;
}

function group({ entry, diff, actor }: Parts): string | null {
	// A deleted group has no current name; the rows that created or deleted it kept theirs.
	const name = (entry.action === "updated" ? null : text(diff.name)) ?? entry.entityName;

	if (entry.action === "created") {
		return t("auditLog.group.created", { actor, group: groupPhrase(name, "acc") });
	}
	if (entry.action === "deleted") {
		return t("auditLog.group.deleted", { actor, group: groupPhrase(name, "acc") });
	}
	if (entry.action !== "updated") return null;

	if (diff.addedMember) {
		return t("auditLog.group.memberAdded", {
			actor,
			person: personPhrase(entry, diff.addedMember, "acc"),
			group: groupPhrase(name, "dat"),
		});
	}
	if (diff.removedMember) {
		return t("auditLog.group.memberRemoved", {
			actor,
			person: personPhrase(entry, diff.removedMember, "acc"),
			group: groupPhrase(name, "abl"),
		});
	}
	if (diff.removedGrant) {
		return t("auditLog.group.grantRemoved", {
			actor,
			group: groupPhrase(name, "gen"),
			project: projectPhrase(entry, diff.removedGrant, "dat"),
		});
	}
	const grant = object(diff.grant);
	const grantedRole = grant ? text(grant.role) : null;
	if (grant && grantedRole) {
		return t("auditLog.group.grantGiven", {
			actor,
			group: groupPhrase(name, "dat"),
			role: grantedRole,
			project: projectPhrase(entry, grant.projectId, "loc"),
		});
	}
	const renamedTo = text(diff.name);
	const described = "description" in diff;
	if (renamedTo && described) {
		return t("auditLog.group.nameAndDescriptionChanged", {
			actor,
			group: groupPhrase(name, "gen"),
		});
	}
	if (renamedTo) return t("auditLog.group.renamed", { actor, name: renamedTo });
	if (described) {
		return t("auditLog.group.descriptionChanged", {
			actor,
			group: groupPhrase(name, "gen"),
		});
	}
	return null;
}

function projectGrant({ entry, diff, actor, isActor }: Parts): string | null {
	const grant = object(diff.grant);
	const grantedRole = grant ? text(grant.role) : null;
	if (grant && grantedRole) {
		return isActor(grant.userId)
			? t("auditLog.project.grantGivenSelf", {
					actor,
					role: grantedRole,
					project: projectPhrase(entry, entry.entityId, "loc"),
				})
			: t("auditLog.project.grantGiven", {
					actor,
					person: personPhrase(entry, grant.userId, "dat"),
					role: grantedRole,
					project: projectPhrase(entry, entry.entityId, "loc"),
				});
	}
	if (diff.revokedGrant) {
		return isActor(diff.revokedGrant)
			? t("auditLog.project.grantRemovedSelf", {
					actor,
					project: projectPhrase(entry, entry.entityId, "dat"),
				})
			: t("auditLog.project.grantRemoved", {
					actor,
					person: personPhrase(entry, diff.revokedGrant, "poss"),
					project: projectPhrase(entry, entry.entityId, "dat"),
				});
	}
	return null;
}

const SETTING_KEYS: Record<string, MessageKey> = {
	maxTokenLifetimeDays: "auditLog.workspace.tokenLifetimeChanged",
	credentialLapseDays: "auditLog.workspace.lapsePeriodChanged",
};

function setting(diff: Diff, actor: string): string | null {
	for (const [field, key] of Object.entries(SETTING_KEYS)) {
		const change = object(diff[field]);
		if (change && typeof change.from === "number" && typeof change.to === "number") {
			return t(key, { actor, from: change.from, to: change.to });
		}
	}
	return null;
}

function workspace({ entry, diff, actor, isActor }: Parts): string | null {
	if (typeof diff.canCreateProjects !== "boolean") return setting(diff, actor);
	const self = isActor(diff.userId);
	if (diff.canCreateProjects) {
		return self
			? t("auditLog.workspace.allowSelf", { actor })
			: t("auditLog.workspace.allow", {
					actor,
					person: personPhrase(entry, diff.userId, "dat"),
				});
	}
	return self
		? t("auditLog.workspace.stopSelf", { actor })
		: t("auditLog.workspace.stop", {
				actor,
				person: personPhrase(entry, diff.userId, "gen"),
			});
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
	const human =
		entry.actorName || (entry.actorId ? t("auditLog.actor.deleted") : t("auditLog.actor.system"));
	const actor = agent ?? human;
	const diff = object(entry.diff) ?? {};
	const parts: Parts = {
		entry,
		diff,
		actor,
		isActor: (userId) => !agent && !!entry.actorId && userId === entry.actorId,
	};
	let sentence = DESCRIBERS[entry.entityType]?.(parts);
	if (!sentence) {
		const kind = entityKindLabel(entry.entityType);
		if (kind && entry.entityName) {
			sentence = t("auditLog.generic.kindNamed", {
				actor,
				kind,
				name: entry.entityName,
			});
		} else if (entry.entityName) {
			sentence = t("auditLog.generic.named", { actor, name: entry.entityName });
		} else {
			sentence = t("auditLog.generic.accessSettings", { actor });
		}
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
