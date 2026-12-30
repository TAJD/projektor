import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetApiFetchStateForTests } from "../utils/api-client";
import AccessPending from "./AccessPending";
import { DeploymentNavLink } from "./DeploymentNavLink";
import DeploymentSettings from "./DeploymentSettings";

const me = {
	email: "me@example.com",
	addedAt: 1_800_000_000,
	addedBy: null,
	signedIn: true,
	isYou: true,
};
const them = {
	email: "them@example.com",
	addedAt: 1_800_000_000,
	addedBy: me.email,
	signedIn: false,
	isYou: false,
};
const sales = { id: "w1", name: "Sales", slug: "sales", yourRole: null, owners: [] };
const ops = { id: "w2", name: "Ops", slug: "ops", yourRole: "owner", owners: [them.email] };
const entry = (id: number, action: string) => ({
	id,
	createdAt: 1_800_000_000,
	actorEmail: me.email,
	action,
	targetEmail: them.email,
	workspaceSlug: "sales",
});

type Reply = { status?: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: string[];

function json({ status = 200, body = {} }: Reply) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

beforeEach(() => {
	__resetApiFetchStateForTests();
	calls = [];
	replies = {
		"GET /auth/me": { body: { deploymentAdmin: true } },
		"GET /auth/admin/deployment": {
			body: { administrators: [me, them], workspaces: [sales, ops] },
		},
		"GET /auth/admin/deployment/activity": {
			body: { items: [entry(2, "admin_added")], nextCursor: null },
		},
	};
	vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
		const call = `${init?.method ?? "GET"} ${input}`;
		calls.push(call);
		return json(replies[call] ?? {});
	});
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const confirm = (name: string) => {
	const dialog = screen.getByRole("dialog");
	const button = [...dialog.querySelectorAll("button")].find((b) => b.textContent === name);
	if (!button) throw new Error(`no ${name} button in the dialog`);
	fireEvent.click(button);
};

describe("DeploymentSettings", () => {
	it("shows administrators, workspaces and the record", async () => {
		render(<DeploymentSettings />);

		expect(await screen.findByText("Has not signed in yet")).toBeTruthy();
		expect(screen.getByText("No owner")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Become owner of Sales" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Become owner of Ops" })).toBeNull();
		expect(screen.getByText(`${me.email} added ${them.email} as an administrator`)).toBeTruthy();
	});

	it("says so to someone who isn't an administrator", async () => {
		replies["GET /auth/admin/deployment"] = { status: 403 };
		render(<DeploymentSettings />);
		expect(await screen.findByText(/Only deployment administrators/)).toBeTruthy();
	});

	it("adds an administrator and clears the field", async () => {
		render(<DeploymentSettings />);
		const field = (await screen.findByLabelText("Email address")) as HTMLInputElement;
		fireEvent.input(field, { target: { value: "new@example.com" } });
		await click("Add administrator");

		await waitFor(() => expect(field.value).toBe(""));
		expect(calls).toContain("POST /auth/admin/administrators");
	});

	it.each([
		[500, /The change was saved, but the list couldn't be refreshed/],
		// Removed while the change went through: it was saved, so don't say otherwise.
		[403, /Only deployment administrators/],
	])("after a saved change, a reload answering %i is not a failed change", async (status, text) => {
		render(<DeploymentSettings />);
		const field = (await screen.findByLabelText("Email address")) as HTMLInputElement;
		fireEvent.input(field, { target: { value: "new@example.com" } });
		replies["GET /auth/admin/deployment"] = { status };
		await click("Add administrator");

		expect(await screen.findByText(text)).toBeTruthy();
		expect(screen.queryByText(/That didn't work|nothing was changed/)).toBeNull();
	});

	it("says what is wrong with a bad address", async () => {
		replies["POST /auth/admin/administrators"] = { status: 400 };
		render(<DeploymentSettings />);
		fireEvent.input(await screen.findByLabelText("Email address"), {
			target: { value: "nobody" },
		});
		await click("Add administrator");
		expect(await screen.findByText("Enter an email address.")).toBeTruthy();
	});

	it("names the workspaces a removed administrator owns", async () => {
		render(<DeploymentSettings />);
		await click(`Remove ${them.email}`);
		expect(screen.getByRole("dialog").textContent).toContain("They own: Ops.");
		confirm("Remove");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(calls).toContain("DELETE /auth/admin/administrators/them%40example.com");
	});

	it.each([
		["adding", "Add administrator", "POST /auth/admin/administrators"],
		["removing", "Remove", "DELETE /auth/admin/administrators/them%40example.com"],
		["removing yourself", "Remove", "DELETE /auth/admin/administrators/me%40example.com"],
		["taking ownership", "Become owner", "POST /auth/admin/workspaces/w1/ownership"],
	])(
		"says plainly that you are no longer an administrator when %s is refused",
		async (what, button, call) => {
			replies[call] = { status: 403 };
			render(<DeploymentSettings />);
			if (what === "adding") {
				fireEvent.input(await screen.findByLabelText("Email address"), {
					target: { value: "new@example.com" },
				});
				await click(button);
			} else {
				const target =
					what === "taking ownership"
						? "Become owner of Sales"
						: `Remove ${what === "removing" ? them.email : me.email}`;
				await click(target);
				confirm(button);
			}
			expect(await screen.findByText(/You are no longer a deployment administrator/)).toBeTruthy();
		}
	);

	it("explains why you can't remove yourself yet", async () => {
		replies["DELETE /auth/admin/administrators/me%40example.com"] = { status: 409 };
		render(<DeploymentSettings />);
		await click(`Remove ${me.email}`);
		confirm("Remove");
		expect(await screen.findByText(/Another administrator has to sign in/)).toBeTruthy();
	});

	it("loads older entries", async () => {
		replies["GET /auth/admin/deployment/activity"] = {
			body: { items: [entry(2, "admin_added")], nextCursor: 2 },
		};
		replies["GET /auth/admin/deployment/activity?before=2"] = {
			body: { items: [entry(1, "ownership_taken")], nextCursor: null },
		};
		render(<DeploymentSettings />);
		await click("Load more");
		expect(await screen.findByText(`${me.email} became owner of sales`)).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
	});
});

describe.each([
	["the sidebar link", () => <DeploymentNavLink />],
	["the access pending panel", () => <AccessPending />],
])("%s", (_, view) => {
	it("leads an administrator to the page", async () => {
		render(view());
		const link = await screen.findByRole("link", { name: "Deployment" });
		expect(link.getAttribute("href")).toBe("/settings/deployment");
	});

	it("offers nothing to anyone else", async () => {
		replies["GET /auth/me"] = { body: { deploymentAdmin: false } };
		render(view());
		await waitFor(() => expect(calls).toContain("GET /auth/me"));
		await new Promise((resolve) => setTimeout(resolve));
		expect(screen.queryByRole("link", { name: "Deployment" })).toBeNull();
	});
});
