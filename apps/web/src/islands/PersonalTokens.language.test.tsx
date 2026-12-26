import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/client";
import { resetLocalesForTests } from "../i18n/locales";
import { resetI18nForTests } from "../i18n/runtime";
import { __resetApiFetchStateForTests } from "../utils/api-client";
import { CredentialLimitsPanel } from "./CredentialLimitsPanel";
import PersonalTokens from "./PersonalTokens";

const TOKEN = {
	id: "t1",
	name: "laptop",
	scopes: ["read"],
	createdAt: 1000,
	lastUsedAt: null,
	expiresAt: 2000,
	ownerName: "Sam Field",
	ownerEmail: "sam@example.com",
};

const LIMITS = {
	maxTokenLifetimeDays: 30,
	credentialLapseDays: 14,
	lapseEnforced: false,
	canEdit: true,
};

/** Text and attributes: a raw key or unfilled placeholder in an aria-label counts too. */
function expectNoRawMessages() {
	expect(document.body.innerHTML).not.toMatch(/\b(auditLog|common|settings|shared|ui)\.[a-zA-Z]/);
	expect(document.body.innerHTML).not.toMatch(/\{[a-zA-Z]+\}/);
}

beforeEach(async () => {
	__resetApiFetchStateForTests();
	await setLocale("tr");
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
	resetLocalesForTests();
	resetI18nForTests();
	document.documentElement.removeAttribute("lang");
});

describe("PersonalTokens under Turkish", () => {
	it("translates what the catalog has and shows English for the rest", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				const path = String(url).split("?")[0];
				const body =
					path === "/auth/me"
						? { user: { email: "me@example.com" }, deploymentAdmin: true }
						: path === "/auth/admin/tokens"
							? { items: [TOKEN], nextCursor: "next" }
							: [];
				return { ok: true, status: 200, json: async () => body };
			})
		);
		render(<PersonalTokens workspaceSlug="ws" />);

		await screen.findByRole("heading", { name: "Everyone's personal tokens" });
		expect(screen.getByRole("heading", { name: "Your personal tokens" })).toBeTruthy();
		expect(await screen.findByText("No personal tokens.")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
		expect(screen.getByRole("columnheader", { name: "Owner" })).toBeTruthy();
		expect(screen.getByRole("columnheader", { name: "Son kullanım" })).toBeTruthy();
		expect(screen.getAllByText("Salt okunur")).toHaveLength(2);
		expect(screen.getAllByText("Asla")).toHaveLength(2);
		expectNoRawMessages();

		const [revoke] = screen.getAllByRole("button", { name: "Revoke laptop of sam@example.com" });
		expect(revoke.textContent).toBe("İptal et");
		fireEvent.click(revoke);
		expect(screen.getByRole("dialog").textContent).toContain(
			"Revoke “laptop”, which belongs to sam@example.com?"
		);
		expectNoRawMessages();
	});
});

describe("CredentialLimitsPanel under Turkish", () => {
	const panel = (limits = LIMITS) =>
		render(<CredentialLimitsPanel workspaceSlug="ws" limits={limits} onSaved={() => {}} />);

	it("shows the form in English where Turkish is missing", () => {
		panel();

		expect(screen.getByRole("heading", { name: "Token limits" })).toBeTruthy();
		expect(screen.getByLabelText("Longest token lifetime (days)")).toBeTruthy();
		expect(screen.getByText(/Nothing lapses on this deployment/)).toBeTruthy();
		fireEvent.input(screen.getByLabelText("Longest token lifetime (days)"), {
			target: { value: "0" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
		expect(screen.getByText("Enter a whole number of days from 1 to 365")).toBeTruthy();
		expectNoRawMessages();
	});

	it("shows the read-only limits the same way", () => {
		panel({ ...LIMITS, canEdit: false });

		expect(screen.getByText("Only an owner can change these.")).toBeTruthy();
		expect(screen.getByText("Days without a sign-in before credentials lapse")).toBeTruthy();
		expectNoRawMessages();
	});
});
