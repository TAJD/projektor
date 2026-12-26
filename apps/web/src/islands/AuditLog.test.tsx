import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/client";
import { resetLocalesForTests } from "../i18n/locales";
import { resetI18nForTests } from "../i18n/runtime";
import { __resetApiFetchStateForTests } from "../utils/api-client";
import AuditLog from "./AuditLog";
import { AuditLogNavLink } from "./AuditLogNavLink";
import { type AuditEntry, describeEntry } from "./audit-log-format";

const NAMES = { sam: "Sam", alex: "Alex", p1: "Apollo" };

function entry(over: Partial<AuditEntry>): AuditEntry {
	return {
		id: "a1",
		createdAt: 1_800_000_000,
		entityType: "member",
		entityId: "alex",
		action: "created",
		actorId: "sam",
		authorKind: "human",
		agentName: null,
		diff: null,
		entityName: "Alex",
		actorName: "Sam",
		names: NAMES,
		emails: {},
		...over,
	};
}

const token = (over: Record<string, unknown> = {}) => ({
	type: "token",
	name: "ci",
	scopes: ["read"],
	userId: "sam",
	email: "sam@example.com",
	...over,
});

const app = (over: Record<string, unknown> = {}) =>
	token({ type: "oauth", name: "claude.ai", scopes: ["projektor:write"], ...over });

const onCredential = (action: string, diff: unknown) => ({
	entityType: "credential",
	entityId: "c1",
	action,
	diff,
});

const onGroup = (diff: unknown, over: Partial<AuditEntry> = {}) => ({
	entityType: "group",
	entityId: "g1",
	entityName: "Core",
	action: "updated",
	diff,
	...over,
});

const onProject = (diff: unknown) => ({
	entityType: "project",
	entityId: "p1",
	entityName: "Apollo",
	action: "updated",
	diff,
});

const onWorkspace = (diff: unknown) => ({
	entityType: "workspace",
	entityId: "w1",
	entityName: "Acme",
	action: "updated",
	diff,
});

const automatic = { actorId: null, actorName: null, authorKind: null } as const;

const SHAPES: Array<[string, Partial<AuditEntry>, string]> = [
	["invite", { diff: { role: "member" } }, "Sam added Alex as member"],
	[
		"first owner",
		{ entityId: "sam", entityName: "Sam", diff: { role: "owner" } },
		"Sam joined as owner",
	],
	[
		"role change",
		{ action: "updated", diff: { role: { from: "member", to: "admin" } } },
		"Sam changed Alex from member to admin",
	],
	[
		"own role change",
		{ action: "updated", entityId: "sam", diff: { role: { from: "owner", to: "admin" } } },
		"Sam changed their own role from owner to admin",
	],
	["removal", { action: "deleted", diff: { role: "viewer" } }, "Sam removed Alex (was viewer)"],
	[
		"auto-join",
		{ ...automatic, diff: { role: "viewer", reason: "auto_join" } },
		"Alex was added as viewer because new sign-ins join automatically",
	],
	[
		"domain map",
		{ ...automatic, diff: { role: "member", reason: "domain_map" } },
		"Alex was added as member because their email domain joins this workspace automatically",
	],
	[
		"admin list",
		{ ...automatic, diff: { role: "owner", reason: "admin_list" } },
		"Alex was added as owner because their email is on the admin list",
	],
	[
		"admin list promotion",
		{
			...automatic,
			action: "updated",
			diff: { role: { from: "viewer", to: "owner" }, reason: "admin_list" },
		},
		"Alex was changed from viewer to owner because their email is on the admin list",
	],
	[
		"public viewer",
		{ ...automatic, diff: { role: "viewer", reason: "public_viewer" } },
		"Alex was added as viewer to give anonymous visitors read-only access",
	],
	[
		"bootstrap",
		{ ...automatic, diff: { role: "owner", reason: "bootstrap" } },
		"Alex was added as owner by the development bootstrap",
	],
	[
		"a reason added later",
		{ ...automatic, diff: { role: "viewer", reason: "scim_sync" } },
		"Alex was added as viewer automatically",
	],
	["token created", onCredential("created", token()), 'Sam created the API token "ci" (read-only)'],
	["token revoked", onCredential("deleted", token()), 'Sam revoked the API token "ci"'],
	[
		"someone else's token revoked",
		onCredential("deleted", token({ userId: "alex" })),
		'Sam revoked the API token "ci" for Alex',
	],
	[
		"bootstrap token",
		{ ...automatic, ...onCredential("created", token({ userId: "alex" })) },
		'The system created the API token "ci" for Alex (read-only)',
	],
	[
		"app connected",
		onCredential("created", app()),
		"Sam connected the app claude.ai (read and write)",
	],
	["app disconnected", onCredential("deleted", app()), "Sam disconnected the app claude.ai"],
	[
		"app revoked by itself",
		onCredential("deleted", app({ reason: "client_revoked" })),
		"The app claude.ai disconnected itself for Sam",
	],
	[
		"sign-in code replayed",
		onCredential("deleted", app({ reason: "code_reused" })),
		"Access for the app claude.ai for Sam was revoked because its sign-in code was used twice",
	],
	[
		"group created",
		onGroup({ name: "Core" }, { action: "created" }),
		'Sam created the group "Core"',
	],
	[
		"group deleted",
		onGroup({ name: "Core" }, { action: "deleted" }),
		'Sam deleted the group "Core"',
	],
	["group renamed", onGroup({ name: "Platform" }), 'Sam renamed a group to "Platform"'],
	[
		"group description",
		onGroup({ description: "x" }),
		'Sam changed the description of the group "Core"',
	],
	[
		"group name and description",
		onGroup({ name: "Core", description: "x" }),
		'Sam updated the name and description of the group "Core"',
	],
	["group member added", onGroup({ addedMember: "alex" }), 'Sam added Alex to the group "Core"'],
	[
		"group member removed",
		onGroup({ removedMember: "alex" }),
		'Sam removed Alex from the group "Core"',
	],
	[
		"group grant",
		onGroup({ grant: { projectId: "p1", role: "member" } }),
		'Sam gave the group "Core" member access to the project "Apollo"',
	],
	[
		"group grant removed",
		onGroup({ removedGrant: "p1" }),
		'Sam removed the access of the group "Core" to the project "Apollo"',
	],
	[
		"project grant",
		onProject({ grant: { userId: "alex", role: "viewer" } }),
		'Sam gave Alex viewer access to the project "Apollo"',
	],
	[
		"project grant removed",
		onProject({ revokedGrant: "alex" }),
		'Sam removed Alex\'s direct access to the project "Apollo"',
	],
	[
		"may create projects",
		onWorkspace({ userId: "alex", canCreateProjects: true }),
		"Sam allowed Alex to create projects",
	],
	[
		"may no longer create projects",
		onWorkspace({ userId: "alex", canCreateProjects: false }),
		"Sam stopped Alex from creating projects",
	],
	[
		"token lifetime limit",
		onWorkspace({ maxTokenLifetimeDays: { from: 90, to: 30 } }),
		"Sam changed the longest token lifetime from 90 to 30 days",
	],
	[
		"sign-in lapse period",
		onWorkspace({ credentialLapseDays: { from: 30, to: 60 } }),
		"Sam changed the sign-in lapse period from 30 to 60 days",
	],
];

describe("describeEntry", () => {
	it.each(SHAPES)("%s", (_, over, sentence) => {
		expect(describeEntry(entry(over))).toMatchObject({ text: sentence, onBehalfOf: null });
	});

	it.each<[string, Partial<AuditEntry>, string]>([
		[
			"an unknown kind with a name",
			{ entityType: "webhook", entityName: "Deploys", diff: { url: "https://x" } },
			'Sam made a change to "Deploys"',
		],
		[
			"an unknown kind without one",
			{ entityType: "webhook", entityName: null, diff: { url: "https://x" } },
			"Sam made a change to access settings",
		],
		[
			"an unknown change to a known kind",
			{ action: "updated", diff: { mfa: true } },
			'Sam made a change to the member "Alex"',
		],
		[
			"a workspace setting added later",
			onWorkspace({ sso: "on" }),
			'Sam made a change to the workspace "Acme"',
		],
		[
			"a credential type added later",
			onCredential("created", { type: "passkey" }),
			'Sam made a change to the credential "Alex"',
		],
	])("reads %s as a sentence", (_, over, sentence) => {
		expect(describeEntry(entry(over)).text).toBe(sentence);
	});

	it("reads deleted people, tokens, groups and projects without showing an id", () => {
		const gone = { entityName: null, actorName: null, names: {} };
		const text = (over: Partial<AuditEntry>) => describeEntry(entry({ ...gone, ...over })).text;

		expect(text({ diff: { role: "member", email: "a@example.com" } })).toBe(
			"A deleted user added a@example.com as member"
		);
		expect(text(onCredential("deleted", { type: "token" }))).toBe(
			"A deleted user revoked a deleted API token for a deleted user"
		);
		expect(text(onGroup({ addedMember: "alex" }, { entityName: null }))).toBe(
			"A deleted user added a deleted user to a deleted group"
		);
		expect(text(onProject({ revokedGrant: "alex" }))).toBe(
			"A deleted user removed a deleted user's direct access to a deleted project"
		);
	});

	const twins = {
		names: { ...NAMES, s1: "Sam", s2: "Sam" },
		emails: {
			sam: "sam@acting.example",
			s1: "sam@one.example",
			s2: "sam@two.example",
		},
		entityName: "Sam",
	};
	const NAMING_A_PERSON: Array<[string, (who: string) => Partial<AuditEntry>]> = [
		["a member", (who) => ({ entityId: who, diff: { role: "member" } })],
		["a token", (who) => onCredential("deleted", token({ userId: who }))],
		["a group member added", (who) => onGroup({ addedMember: who })],
		["a group member removed", (who) => onGroup({ removedMember: who })],
		["a project grant", (who) => onProject({ grant: { userId: who, role: "viewer" } })],
		["a project grant removed", (who) => onProject({ revokedGrant: who })],
		["project creation", (who) => onWorkspace({ userId: who, canCreateProjects: true })],
		["an unknown change", (who) => ({ entityId: who, action: "updated", diff: { mfa: true } })],
	];

	it.each(NAMING_A_PERSON)("tells two people called Sam apart: %s", (_, about) => {
		const read = (who: string, actorId = "sam") =>
			describeEntry(entry({ ...twins, ...about(who), actorId }));
		const [one, two] = [read("s1"), read("s2")];

		expect(one.text).toBe(two.text);
		expect([one.byEmail, one.affectedEmail]).toEqual(["sam@acting.example", "sam@one.example"]);
		expect(two.affectedEmail).toBe("sam@two.example");
		expect(read("s1", "s2")).toMatchObject({ byEmail: "sam@two.example" });
		// Acting on oneself: once.
		expect(read("s1", "s1")).toMatchObject({ byEmail: "sam@one.example", affectedEmail: null });
	});

	it("falls back to the recorded email of a deleted person, and prefers the current one", () => {
		const diff = { role: "member", email: "then@example.com" };
		expect(describeEntry(entry({ diff, names: {} })).affectedEmail).toBe("then@example.com");
		expect(describeEntry(entry({ diff, emails: { alex: "now@example.com" } })).affectedEmail).toBe(
			"now@example.com"
		);
		expect(describeEntry(entry({ diff, actorId: "alex" })).byEmail).toBe("then@example.com");
		expect(describeEntry(entry({ diff: { role: "member" } }))).toMatchObject({
			byEmail: null,
			affectedEmail: null,
		});
	});

	it("names the acting agent, and whom it acted for, when the API says", () => {
		const over = {
			authorKind: "agent" as const,
			agentName: "release-bot",
			entityId: "sam",
			action: "updated",
			diff: { role: { from: "owner", to: "admin" } },
			entityName: "Sam",
		};
		expect(describeEntry(entry(over))).toMatchObject({
			text: "release-bot changed Sam from owner to admin",
			onBehalfOf: "Sam",
		});
		expect(describeEntry(entry({ ...over, agentName: null })).onBehalfOf).toBeNull();
	});
});

type Reply = { status: number; body?: unknown; onRead?: () => void };

const ok = (items: AuditEntry[], nextCursor: string | null = null, retentionDays = 90): Reply => ({
	status: 200,
	body: { items, nextCursor, retentionDays },
});

const invite = (id: string, who = "Alex") =>
	entry({ id, diff: { role: "member" }, names: { ...NAMES, alex: who } });

function mockApi(...replies: Array<Reply | Promise<Reply>>) {
	const fetchMock = vi.fn(async (_url: string) => {
		const reply = await (replies.length > 1 ? replies.shift() : replies[0]);
		const { status, body, onRead } = reply as Reply;
		const json = async () => {
			onRead?.();
			return body;
		};
		return { ok: status < 400, status, json, text: async () => "" };
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

const urls = (fetchMock: ReturnType<typeof mockApi>) => fetchMock.mock.calls.map((c) => c[0]);

const page = () => render(<AuditLog workspaceSlug="acme" />);

const rows = () => screen.queryAllByRole("listitem").map((li) => li.firstChild?.textContent);

const chooseKind = (label: string) => {
	fireEvent.click(screen.getByRole("combobox", { name: "Kind of change" }));
	fireEvent.click(screen.getByRole("option", { name: label }));
};

beforeEach(() => {
	__resetApiFetchStateForTests();
	history.replaceState(null, "", "/settings/audit-log");
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("AuditLog", () => {
	it("lists entries in the order returned, with when and how long they are kept", async () => {
		const fetchMock = mockApi(ok([invite("a2", "Bo"), invite("a1")]));
		page();

		expect(screen.getByRole("status").textContent).toBe("Loading the audit log…");
		await screen.findByRole("list");
		expect(rows()).toEqual(["Sam added Bo as member", "Sam added Alex as member"]);
		expect(document.querySelector("time")?.getAttribute("datetime")).toBe(
			new Date(1_800_000_000_000).toISOString()
		);
		expect(screen.getByText(/Entries are kept for 90 days\./)).toBeTruthy();
		expect(urls(fetchMock)).toEqual(["/api/workspaces/acme/audit-log"]);
		expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
	});

	it.each<[string, Partial<AuditEntry>, string]>([
		[
			"a token for all workspaces",
			onCredential("created", token({ allWorkspaces: true })),
			'Sam created the API token "ci" (read-only), which works in all of their workspaces',
		],
		[
			"revoking one",
			onCredential("deleted", token({ allWorkspaces: true })),
			'Sam revoked the API token "ci", which worked in all of their workspaces',
		],
		[
			"a join with one such token",
			{ diff: { role: "member", allWorkspaceTokens: 1 } },
			"Sam added Alex as member; they already hold 1 API token that works in all of their workspaces",
		],
		[
			"a join with two",
			{ diff: { role: "member", allWorkspaceTokens: 2 } },
			"Sam added Alex as member; they already hold 2 API tokens that work in all of their workspaces",
		],
		[
			"the person's own join",
			{ entityId: "sam", diff: { role: "owner", allWorkspaceTokens: 2 } },
			"Sam joined as owner; they already hold 2 API tokens that work in all of their workspaces",
		],
		[
			"an automatic join",
			{ ...automatic, diff: { role: "viewer", reason: "auto_join", allWorkspaceTokens: 1 } },
			"Alex was added as viewer because new sign-ins join automatically; they already hold 1 API token that works in all of their workspaces",
		],
	])("says so for %s", async (_, over, sentence) => {
		mockApi(ok([entry(over)]));
		page();

		await screen.findByRole("list");
		expect(rows()).toEqual([sentence]);
	});

	it("shows who acted and who was affected by email", async () => {
		const emails = { sam: "sam@one.example", alex: "alex@example.com" };
		mockApi(ok([entry({ diff: { role: "member" }, emails })]));
		page();

		await screen.findByRole("list");
		expect(screen.getByText("By sam@one.example")).toBeTruthy();
		expect(screen.getByText("Affects alex@example.com")).toBeTruthy();
	});

	it("filters by kind and keeps the choice in the URL", async () => {
		const fetchMock = mockApi(ok([invite("a1")]), ok([invite("a2", "Bo")]), ok([invite("a1")]));
		page();
		await screen.findByRole("list");

		chooseKind("Groups");
		await screen.findByText("Sam added Bo as member");
		expect(location.search).toBe("?kind=group");
		expect(urls(fetchMock)[1]).toBe("/api/workspaces/acme/audit-log?entityType=group");
		expect(screen.getByText("Showing 1 change.")).toBeTruthy();

		chooseKind("All changes");
		await screen.findByText("Sam added Alex as member");
		expect(location.search).toBe("");
		expect(localStorage.length).toBe(0);
	});

	it("starts from the filter in the URL, ignoring one it does not know", async () => {
		history.replaceState(null, "", "/settings/audit-log?kind=credential");
		const fetchMock = mockApi(ok([]));
		page();
		await screen.findByText("No changes of this kind.");
		expect(urls(fetchMock)).toEqual(["/api/workspaces/acme/audit-log?entityType=credential"]);

		cleanup();
		__resetApiFetchStateForTests();
		history.replaceState(null, "", "/settings/audit-log?kind=nonsense");
		page();
		await screen.findByText("No changes recorded yet.");
		expect(urls(fetchMock)[1]).toBe("/api/workspaces/acme/audit-log");
	});

	it("drops a slower answer for a filter that is no longer chosen", async () => {
		let release: (reply: Reply) => void = () => {};
		const slow = new Promise<Reply>((resolve) => {
			release = resolve;
		});
		mockApi(ok([]), slow, ok([invite("a3", "Cy")]));
		page();
		await screen.findByText("No changes recorded yet.");

		chooseKind("Groups");
		chooseKind("Members");
		await screen.findByText("Sam added Cy as member");
		await new Promise<void>((onRead) => release({ ...ok([invite("a2", "Bo")]), onRead }));
		// Everything that follows reading the body is microtasks, all run before the next task.
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(rows()).toEqual(["Sam added Cy as member"]);
	});

	it("loads older entries, announces them and keeps focus on the button", async () => {
		const fetchMock = mockApi(
			ok([invite("a3", "Cy")], "5:a3"),
			ok([invite("a2", "Bo")], "4:a2"),
			ok([invite("a1")])
		);
		page();
		const button = await screen.findByRole("button", { name: "Load older" });

		button.focus();
		fireEvent.click(button);
		await screen.findByText("Loaded 1 older change.");
		expect(rows()).toEqual(["Sam added Cy as member", "Sam added Bo as member"]);
		expect(urls(fetchMock)[1]).toBe("/api/workspaces/acme/audit-log?cursor=5%3Aa3");
		expect(document.activeElement).toBe(button);

		fireEvent.click(button);
		await vi.waitFor(() => expect(rows()).toHaveLength(3));
		// The button left with the last page: focus goes to the first entry it brought.
		await vi.waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole("listitem")[2]));
		expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
	});

	it("asks once while older entries are on the way, without disabling the button", async () => {
		const fetchMock = mockApi(ok([invite("a2")], "5:a2"), new Promise<Reply>(() => {}));
		page();
		const button = await screen.findByRole("button", { name: "Load older" });

		fireEvent.click(button);
		await screen.findByRole("button", { name: "Loading…" });
		fireEvent.click(button);

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(button.getAttribute("aria-disabled")).toBe("true");
		expect((button as HTMLButtonElement).disabled).toBe(false);
	});

	it("keeps what is shown when loading older fails, and can try again", async () => {
		mockApi(ok([invite("a2", "Bo")], "5:a2"), { status: 500 }, ok([invite("a1")]));
		page();
		fireEvent.click(await screen.findByRole("button", { name: "Load older" }));

		expect((await screen.findByRole("alert")).textContent).toBe("Couldn't load older changes.");
		expect(rows()).toEqual(["Sam added Bo as member"]);

		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await vi.waitFor(() => expect(rows()).toHaveLength(2));
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("can try again when the first load fails", async () => {
		mockApi({ status: 500 }, ok([invite("a1")]));
		page();

		expect((await screen.findByRole("alert")).textContent).toBe("Couldn't load the audit log.");
		expect(screen.queryByRole("combobox")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await screen.findByRole("list");
		await vi.waitFor(() => expect(document.activeElement?.tagName).toBe("LI"));
	});

	it("moves focus to the filter when a retry finds nothing", async () => {
		mockApi({ status: 500 }, ok([]));
		page();

		fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
		await screen.findByText("No changes recorded yet.");
		await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox")));
	});

	it("keeps the filter when loading a filtered list fails", async () => {
		mockApi(ok([invite("a1")]), { status: 500 }, ok([invite("a2", "Bo")]));
		page();
		await screen.findByRole("list");

		chooseKind("Members");
		await screen.findByRole("alert");
		expect(screen.getByRole("combobox", { name: "Kind of change" })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await screen.findByText("Sam added Bo as member");
	});

	it("offers all changes from an empty filtered list", async () => {
		history.replaceState(null, "", "/settings/audit-log?kind=group");
		mockApi(ok([]), ok([invite("a1")]));
		page();

		fireEvent.click(await screen.findByRole("button", { name: "Show all changes" }));
		await screen.findByRole("list");
		expect(location.search).toBe("");
		expect(document.activeElement).toBe(screen.getByRole("combobox"));
	});

	it("tells anyone but an owner or admin why there is nothing here", async () => {
		mockApi({ status: 403 });
		page();

		await screen.findByText("Only owners and admins can read the audit log.");
		expect(screen.getByRole("link", { name: "Go to projects" })).toBeTruthy();
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByRole("list")).toBeNull();
		expect(screen.queryByRole("combobox")).toBeNull();
		expect(screen.queryByText(/kept for/)).toBeNull();
	});

	it("removes entries when access is lost while paging", async () => {
		mockApi(ok([invite("a2")], "5:a2"), { status: 403 });
		page();
		fireEvent.click(await screen.findByRole("button", { name: "Load older" }));

		await screen.findByText("Only owners and admins can read the audit log.");
		expect(screen.queryByRole("list")).toBeNull();
	});
});

describe("AuditLogNavLink", () => {
	it.each(["owner", "admin"])("shows the link to an %s", async (currentUserRole) => {
		mockApi({ status: 200, body: { currentUserRole } });
		render(<AuditLogNavLink workspaceSlug="acme" />);

		const link = await screen.findByRole("link", { name: "Audit log" });
		expect(link.getAttribute("href")).toBe("/settings/audit-log");
	});

	it.each(["member", "viewer"])("shows nothing to a %s", async (currentUserRole) => {
		const fetchMock = mockApi({ status: 200, body: { currentUserRole } });
		const { container } = render(<AuditLogNavLink workspaceSlug="acme" />);

		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(container.innerHTML).toBe("");
	});
});

describe("AuditLog — language changes", () => {
	afterEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		document.documentElement.removeAttribute("lang");
	});

	it("renders entries, labels and feedback in Turkish, then updates in place", async () => {
		await setLocale("tr");
		const emails = { sam: "sam@one.example", alex: "alex@example.com" };
		const member = entry({ id: "a2", diff: { role: "member" }, emails });
		const credential = entry({ id: "c1", ...onCredential("created", app()) });
		mockApi(ok([member, credential]));
		page();

		await screen.findByRole("list");
		expect(rows()).toEqual([
			"Sam, Alex adlı kişiyi member rolüyle ekledi",
			"Sam, claude.ai uygulamasını bağladı (okuma ve yazma)",
		]);
		expect(screen.getByText("Yapan: sam@one.example")).toBeTruthy();
		expect(screen.getByText("Etkilenen: alex@example.com")).toBeTruthy();
		expect(screen.getByRole("combobox", { name: "Değişiklik türü" })).toBeTruthy();
		expect(screen.getByText("Kayıtlar 90 gün saklanır.")).toBeTruthy();

		await setLocale("en");
		await screen.findByText("Sam added Alex as member");
		expect(screen.getByText("Sam connected the app claude.ai (read and write)")).toBeTruthy();
		expect(screen.getByText("By sam@one.example")).toBeTruthy();
	});

	it("localizes the navigation link", async () => {
		await setLocale("tr");
		mockApi({ status: 200, body: { currentUserRole: "owner" } });
		render(<AuditLogNavLink workspaceSlug="acme" />);

		const link = await screen.findByRole("link", { name: "Denetim günlüğü" });
		expect(link.textContent).toContain("Denetim günlüğü");
	});

	it("renders every generated entry sentence in Turkish", async () => {
		await setLocale("tr");
		for (const [name, over, english] of SHAPES) {
			const localized = describeEntry(entry(over)).text;
			expect(localized, name).not.toBe(english);
			expect(localized, name).not.toMatch(/\{[a-zA-Z][a-zA-Z0-9]*\}/);
			expect(localized, name).not.toContain("undefined");
		}
	});

	it("localizes the all-workspace token notes", async () => {
		await setLocale("tr");
		const cases: Array<[string, Partial<AuditEntry>, string]> = [
			[
				"a token for all workspaces",
				onCredential("created", token({ allWorkspaces: true })),
				"Sam, “ci” adlı API token'ını oluşturdu (salt okunur); bu token sahibinin tüm çalışma alanlarında çalışır",
			],
			[
				"revoking one",
				onCredential("deleted", token({ allWorkspaces: true })),
				"Sam, “ci” adlı API token'ını iptal etti; bu token sahibinin tüm çalışma alanlarında çalışıyordu",
			],
			[
				"a join with one such token",
				{ diff: { role: "member", allWorkspaceTokens: 1 } },
				"Sam, Alex adlı kişiyi member rolüyle ekledi; zaten tüm çalışma alanlarında çalışan 1 API token'ı var",
			],
			[
				"a join with two",
				{ diff: { role: "member", allWorkspaceTokens: 2 } },
				"Sam, Alex adlı kişiyi member rolüyle ekledi; zaten tüm çalışma alanlarında çalışan 2 API token'ı var",
			],
		];
		for (const [name, over, expected] of cases) {
			expect(describeEntry(entry(over)).text, name).toBe(expected);
		}
	});
});
