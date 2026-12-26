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
	it("renders the personal-token sections, headings and revoke dialog in Turkish", async () => {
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

		await screen.findByRole("heading", { name: "Herkesin kişisel token'ları" });
		expect(screen.getByRole("heading", { name: "Kişisel token'larınız" })).toBeTruthy();
		expect(await screen.findByText("Kişisel token yok.")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Daha fazla yükle" })).toBeTruthy();
		expect(screen.getByRole("columnheader", { name: "Sahip" })).toBeTruthy();
		expect(screen.getByRole("columnheader", { name: "Son kullanım" })).toBeTruthy();
		expect(
			screen.getByText(
				"Yalnızca dağıtım yöneticileri tarafından görülür. Her token, sahibinin tüm çalışma alanlarında çalışır."
			)
		).toBeTruthy();
		expect(
			screen.getByText(
				"Bunlar yalnızca bu çalışma alanında değil, tüm çalışma alanlarınızda çalışır."
			)
		).toBeTruthy();
		expect(screen.getAllByText("Salt okunur")).toHaveLength(2);
		expect(screen.getAllByText("Asla")).toHaveLength(2);
		expectNoRawMessages();

		const [revoke] = screen.getAllByRole("button", {
			name: "sam@example.com adlı kullanıcının laptop token'ını iptal et",
		});
		expect(revoke.textContent).toBe("İptal et");
		fireEvent.click(revoke);
		expect(screen.getByRole("dialog").textContent).toContain(
			"sam@example.com adlı kullanıcıya ait laptop token'ı iptal edilsin mi?"
		);
		expectNoRawMessages();
	});
});

describe("CredentialLimitsPanel under Turkish", () => {
	const panel = (limits = LIMITS) =>
		render(<CredentialLimitsPanel workspaceSlug="ws" limits={limits} onSaved={() => {}} />);

	it("shows the form in Turkish", () => {
		panel();

		expect(screen.getByRole("heading", { name: "Token limitleri" })).toBeTruthy();
		expect(screen.getByLabelText("En uzun token ömrü (gün)")).toBeTruthy();
		expect(
			screen.getByText(
				/Bu dağıtımda Cloudflare Access yapılandırılmadığı için hiçbir kimlik bilgisi geçersizleşmez/
			)
		).toBeTruthy();
		fireEvent.input(screen.getByLabelText("En uzun token ömrü (gün)"), {
			target: { value: "0" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Limitleri kaydet" }));
		expect(screen.getByText("1 ile 365 arasında bir tam gün sayısı girin")).toBeTruthy();
		expectNoRawMessages();
	});

	it("shows the read-only limits the same way", () => {
		panel({ ...LIMITS, canEdit: false });

		expect(screen.getByText("Bunları yalnızca bir sahip değiştirebilir.")).toBeTruthy();
		expect(
			screen.getByText("Kimlik bilgileri geçersizleşmeden önce oturum açılmadan geçen gün sayısı")
		).toBeTruthy();
		expectNoRawMessages();
	});
});
