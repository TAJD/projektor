import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/client";
import {
	getLocales,
	getProductLocales,
	LOCALE_STORAGE_KEY,
	registerLocale,
	resetLocalesForTests,
} from "../i18n/locales";
import { resetI18nForTests } from "../i18n/runtime";
import { AccountMenu } from "./AccountMenu";

// A language that exists only in the test: it has no AccountMenu code, yet the
// registry-driven selector must offer it and switch the whole interface to it.
const ESPERANTO = {
	"account.menu": "Konto",
	"account.language": "Lingvo",
	"account.refreshSession": "Refreŝigi",
	"account.logOut": "Elsaluti",
	"account.theme": "Etoso",
	"account.density": "Denseco",
	"account.sidebar": "Flankobreto",
	"shell.theme.system": "Sistemo",
	"shell.theme.light": "Lumo",
	"shell.theme.dark": "Mallumo",
};

function stubMeFetch() {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue({
			ok: true,
			json: () =>
				Promise.resolve({
					user: { id: "u1", name: "Jane Doe", email: "jane@example.com" },
				}),
		})
	);
}

function stubDisplayNamePromptFetch() {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue({
			ok: true,
			json: () =>
				Promise.resolve({
					user: { id: "u1", name: "opaque123", email: "opaque123@example.com" },
					needsDisplayName: true,
				}),
		})
	);
}

beforeEach(() => {
	localStorage.clear();
	document.documentElement.removeAttribute("lang");
	document.documentElement.removeAttribute("dir");
	document.documentElement.removeAttribute("data-locale");
	resetLocalesForTests();
	resetI18nForTests();
	registerLocale({
		code: "eo",
		label: "Esperanto",
		load: () => ESPERANTO,
	});
});

afterEach(() => {
	resetLocalesForTests();
	resetI18nForTests();
});

describe("AccountMenu — language selector", () => {
	it("offers registered languages as native options and switches without a component change", async () => {
		stubMeFetch();
		render(<AccountMenu />);
		fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));

		const select = screen.getByLabelText("Language") as HTMLSelectElement;
		expect(select.tagName).toBe("SELECT");
		const registered = getLocales();
		expect([...select.options].map((option) => option.value)).toEqual(
			registered.map((locale) => locale.code)
		);
		expect([...select.options].map((option) => option.textContent)).toEqual(
			registered.map((locale) => locale.label)
		);

		fireEvent.change(select, { target: { value: "eo" } });

		await waitFor(() => expect(document.documentElement.lang).toBe("eo"));
		expect(screen.getByRole("menu", { name: "Konto" })).toBeTruthy();
		expect(screen.getByText("Lingvo")).toBeTruthy();
		expect(screen.getByText("Refreŝigi")).toBeTruthy();
		expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("eo");

		await waitFor(() => expect(select.disabled).toBe(false));
		fireEvent.change(screen.getByLabelText("Lingvo"), { target: { value: "en" } });
		await waitFor(() => expect(document.documentElement.lang).toBe("en"));
		expect(screen.getByRole("menu", { name: "Account" })).toBeTruthy();
		expect(screen.getByText("Language")).toBeTruthy();
	});

	it("keeps the test-only language out of the product registry", () => {
		const productCodes = getProductLocales().map((locale) => locale.code);
		expect(productCodes).not.toContain("eo");
		expect(getLocales().map((locale) => locale.code)).toEqual([...productCodes, "eo"]);
	});

	it("translates the display-name prompt and its validation error in place", async () => {
		await setLocale("tr");
		stubDisplayNamePromptFetch();
		render(<AccountMenu />);

		const dialog = await screen.findByRole("dialog", { name: "Sizi nasıl çağıralım?" });
		expect(within(dialog).getByLabelText("Görünen ad")).toBeTruthy();
		expect(
			within(dialog).getByText("Bu ad yorumlarınızın ve etkinliğinizin yanında görünür.")
		).toBeTruthy();

		const form = within(dialog)
			.getByRole("button", { name: "Şimdilik atla" })
			.closest("form") as HTMLFormElement;
		fireEvent.submit(form);
		expect(await screen.findByText("Bir görünen ad girin.")).toBeTruthy();

		await setLocale("en");
		expect(await screen.findByRole("dialog", { name: "What should we call you?" })).toBeTruthy();
		expect(await screen.findByText("Enter a display name.")).toBeTruthy();
		expect(screen.queryByText("Bir görünen ad girin.")).toBeNull();
	});
});
