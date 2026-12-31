// PROJ-1273: inviting, removing and changing the role of members from the Members tab.
import { fireEvent, render, screen, within } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import GroupManager from "./GroupManager";

const ME = { id: "u1", email: "olive@example.com", name: "Olive Owner", role: "owner" };
const MO = { id: "u2", email: "mo@example.com", name: "Mo Member", role: "member" };

interface Sent {
	method: string;
	url: string;
	body: unknown;
}

const reply = (body: unknown, status = 200) =>
	Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

function mockApi(
	opts: Readonly<{
		role?: string;
		tokens?: unknown;
		write?: (sent: Sent, members: Array<typeof MO>) => { error: string; status: number } | null;
	}> = {}
) {
	const members = [ME, MO];
	const sent: Sent[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			const u = String(url);
			const method = init?.method ?? "GET";
			if (method !== "GET") {
				const write = { method, url: u, body: init?.body && JSON.parse(String(init.body)) };
				sent.push(write);
				const refused = opts.write?.(write, members);
				return refused ? reply({ error: refused.error }, refused.status) : reply({ ok: true });
			}
			if (u.includes("/tokens")) {
				return opts.tokens === undefined
					? reply({ error: "no" }, 500)
					: reply(opts.tokens as unknown);
			}
			if (u.includes("/member-groups")) return reply([]);
			if (u.includes("/groups") || u.includes("/api/projects")) return reply([]);
			if (u.includes("/auth/me")) return reply({ user: { id: ME.id } });
			return reply({ members: [...members], currentUserRole: opts.role ?? "owner" });
		})
	);
	return sent;
}

async function openMembers() {
	render(<GroupManager workspaceSlug="my-ws" />);
	fireEvent.click(await screen.findByRole("tab", { name: "Members" }));
}

// The table and the phone cards are both in the DOM; CSS hides one.
const first = (role: string, name: string) => screen.getAllByRole(role, { name })[0];
const roleSelect = () => first("combobox", "Role for Mo Member") as HTMLSelectElement;
const removeMo = () => fireEvent.click(first("button", "Remove Mo Member from the workspace"));

function invite(email: string, role: string) {
	fireEvent.input(screen.getByLabelText("Email to invite"), { target: { value: email } });
	fireEvent.change(screen.getByLabelText("Role for the invited person"), {
		target: { value: role },
	});
	fireEvent.click(screen.getByRole("button", { name: "Invite" }));
}

const emailField = () => screen.getByLabelText("Email to invite") as HTMLInputElement;

describe("inviting", () => {
	it("says that no email is sent and that Cloudflare Access must allow them", async () => {
		mockApi();
		await openMembers();

		expect(screen.getByText(/^No email is sent/).textContent).toContain("Cloudflare Access");
	});

	it("sends the email and role, then clears the field", async () => {
		const sent = mockApi();
		await openMembers();
		invite(" new@example.com ", "admin");

		await vi.waitFor(() => expect(emailField().value).toBe(""));
		expect(sent).toEqual([
			{
				method: "POST",
				url: "/api/workspaces/my-ws/members",
				body: { email: "new@example.com", role: "admin" },
			},
		]);
	});

	it("shows why the server refused and keeps the address", async () => {
		mockApi({ write: () => ({ error: "Already a member", status: 409 }) });
		await openMembers();
		invite("mo@example.com", "member");

		expect((await screen.findByRole("alert")).textContent).toBe("Already a member");
		expect(emailField().value).toBe("mo@example.com");
	});

	it("lets an admin offer only member and viewer, and not change or remove anyone", async () => {
		mockApi({ role: "admin" });
		await openMembers();

		const select = screen.getByLabelText("Role for the invited person");
		expect(
			within(select)
				.getAllByRole("option")
				.map((o) => o.textContent)
		).toEqual(["viewer", "member"]);
		expect(screen.queryByRole("combobox", { name: "Role for Mo Member" })).toBeNull();
		expect(screen.queryByRole("button", { name: /from the workspace$/ })).toBeNull();
	});
});

describe("changing a role", () => {
	it("asks first, and leaves the role alone on cancel", async () => {
		const sent = mockApi();
		await openMembers();
		fireEvent.change(roleSelect(), { target: { value: "viewer" } });

		const dialog = await screen.findByRole("dialog", { name: "Change role?" });
		expect(dialog.textContent).toContain("Change Mo Member from member to viewer?");
		expect(roleSelect().value).toBe("member");
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

		expect(screen.queryByRole("dialog")).toBeNull();
		expect(sent).toEqual([]);
	});

	it("sends the new role once confirmed", async () => {
		const sent = mockApi();
		await openMembers();
		fireEvent.change(roleSelect(), { target: { value: "viewer" } });
		fireEvent.click(screen.getByRole("button", { name: "Change role" }));

		await vi.waitFor(() =>
			expect(sent).toEqual([
				{ method: "PATCH", url: "/api/workspaces/my-ws/members/u2", body: { role: "viewer" } },
			])
		);
	});

	it("warns about your own role, and offers no way to remove yourself", async () => {
		mockApi();
		await openMembers();
		expect(screen.queryByRole("button", { name: "Remove Olive Owner from the workspace" })).toBe(
			null
		);

		fireEvent.change(first("combobox", "Role for Olive Owner"), { target: { value: "admin" } });
		const dialog = await screen.findByRole("dialog", { name: "Change role?" });
		expect(dialog.textContent).toContain("This is your own role.");
	});
});

describe("removing", () => {
	it("names the person's own tokens before removing them", async () => {
		const sent = mockApi({
			tokens: [
				{ name: "ci-deploy", ownerId: MO.id },
				{ name: "olive-laptop", ownerId: ME.id },
			],
		});
		await openMembers();
		removeMo();

		const dialog = await screen.findByRole("dialog", { name: "Remove from workspace?" });
		expect(await within(dialog).findByText("ci-deploy")).toBeTruthy();
		expect(dialog.textContent).toContain("This API token stops working:");
		expect(dialog.textContent).not.toContain("olive-laptop");
		fireEvent.click(within(dialog).getByRole("button", { name: "Remove member" }));

		await vi.waitFor(() =>
			expect(sent).toEqual([
				{ method: "DELETE", url: "/api/workspaces/my-ws/members/u2", body: undefined },
			])
		);
	});

	it("still allows removal when the tokens can't be listed", async () => {
		mockApi();
		await openMembers();
		removeMo();

		const dialog = await screen.findByRole("dialog", { name: "Remove from workspace?" });
		expect(await within(dialog).findByText(/couldn't be listed/)).toBeTruthy();
		const confirm = within(dialog).getByRole("button", { name: "Remove member" });
		expect((confirm as HTMLButtonElement).disabled).toBe(false);
	});

	it("offers a retry when the member went but their apps stayed connected", async () => {
		let attempts = 0;
		const sent = mockApi({
			tokens: [],
			write: (_write, members) => {
				attempts++;
				if (attempts > 1) return null;
				members.splice(members.indexOf(MO), 1);
				return { error: "Remove them again to retry.", status: 409 };
			},
		});
		await openMembers();
		removeMo();
		const confirm = await screen.findByRole("button", { name: "Remove member" });
		await vi.waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
		fireEvent.click(confirm);

		fireEvent.click(await screen.findByRole("button", { name: "Try removing Mo Member again" }));

		await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
			"DELETE /api/workspaces/my-ws/members/u2",
			"DELETE /api/workspaces/my-ws/members/u2",
		]);
	});

	it("offers no retry when the member is still there", async () => {
		mockApi({
			tokens: [],
			write: () => ({ error: "A workspace must keep at least one owner", status: 409 }),
		});
		await openMembers();
		removeMo();
		const confirm = await screen.findByRole("button", { name: "Remove member" });
		await vi.waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
		fireEvent.click(confirm);

		expect((await screen.findByRole("alert")).textContent).toBe(
			"A workspace must keep at least one owner"
		);
		expect(screen.queryByRole("button", { name: /^Try removing/ })).toBeNull();
	});
});
