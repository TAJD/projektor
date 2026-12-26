import { fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/client";
import { resetLocalesForTests } from "../i18n/locales";
import { resetI18nForTests } from "../i18n/runtime";
import ConnectAgentGuide from "./ConnectAgentGuide";

const MCP_URL = "https://projektor.example.workers.dev/mcp/w1";
const MCP_URL_2 = "https://projektor.example.workers.dev/mcp/w2";

function stubFetch(mcpUrl = MCP_URL) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ mcpUrl }) })
	);
}

function stubClipboard() {
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	return writeText;
}

describe("ConnectAgentGuide", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("renders nothing without a workspace slug", () => {
		const { container } = render(<ConnectAgentGuide />);
		expect(container.textContent).toBe("");
	});

	it("starts with the client question, no default selection, and a prompt", () => {
		vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {})));
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		expect(screen.getByText("Which client are you using?")).toBeTruthy();
		const radios = screen.getAllByRole("radio");
		expect(radios).toHaveLength(6);
		expect(radios.every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
		expect(screen.getByText("Select a client above to see its setup steps.")).toBeTruthy();
	});

	it("groups options by product family without company names", () => {
		vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {})));
		const { container } = render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		const groupLabels = Array.from(container.querySelectorAll("[id^='connect-agent-group-']")).map(
			(label) => label.textContent?.trim()
		);
		expect(groupLabels).toEqual([
			"ChatGPT & Codex",
			"Claude & Claude Code",
			"Antigravity",
			"Others / custom",
		]);
		const optionLabels = screen
			.getAllByRole("radio")
			.map((radio) => radio.closest("label")?.textContent?.trim());
		expect(optionLabels).toEqual([
			"ChatGPT",
			"Codex CLI",
			"Claude app",
			"Claude Code",
			"Antigravity CLI",
			"Other / custom",
		]);
		expect(container.textContent).not.toMatch(/OpenAI|Anthropic|Google/i);
	});

	it("selects a client and replaces the prompt with its panel", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		const chatgpt = screen.getByRole("radio", { name: "ChatGPT" });
		expect((chatgpt as HTMLInputElement).checked).toBe(false);
		fireEvent.click(chatgpt);
		expect((chatgpt as HTMLInputElement).checked).toBe(true);
		expect(await screen.findByRole("heading", { name: "ChatGPT" })).toBeTruthy();
		expect(screen.queryByText("Select a client above to see its setup steps.")).toBeNull();
	});

	it("shows a verified badge, server URL and OAuth-only steps for ChatGPT", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "ChatGPT" }));
		expect(await screen.findByText(MCP_URL)).toBeTruthy();
		expect(screen.getByText("Verified")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Copy server URL" })).toBeTruthy();
		expect(screen.queryByRole("radio", { name: "API token" })).toBeNull();
		expect(screen.getByText(/Add custom MCP server/i)).toBeTruthy();
		expect(screen.getByText(/list_workspaces/)).toBeTruthy();
		expect(screen.queryByText("<MCP URL>")).toBeNull();
	});

	it("shows a verified badge and OAuth-only steps for Claude app", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Claude app" }));
		expect(await screen.findByText(MCP_URL)).toBeTruthy();
		expect(screen.getByText("Verified")).toBeTruthy();
		expect(screen.queryByRole("radio", { name: "API token" })).toBeNull();
		expect(screen.getByText(/Add custom connector/i)).toBeTruthy();
		expect(screen.getByText(/list_workspaces/)).toBeTruthy();
	});

	it("generates Codex CLI OAuth and token commands with the real URL", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
		const oauthCommand = `codex mcp add projektor --url "${MCP_URL}"`;
		expect(await screen.findByText(oauthCommand)).toBeTruthy();
		expect(screen.getByText("Not verified")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
		expect(screen.getByText(/codex mcp login projektor/)).toBeTruthy();
		expect((screen.getByRole("radio", { name: "OAuth" }) as HTMLInputElement).checked).toBe(true);
		expect(screen.queryByText("<MCP URL>")).toBeNull();

		fireEvent.click(screen.getByRole("radio", { name: "API token" }));
		const tokenCommand = `codex mcp add projektor --url "${MCP_URL}" --bearer-token-env-var PROJEKTOR_TOKEN`;
		expect(await screen.findByText(tokenCommand)).toBeTruthy();
		expect((screen.getByRole("radio", { name: "API token" }) as HTMLInputElement).checked).toBe(
			true
		);
		expect(screen.getByText(/export PROJEKTOR_TOKEN/)).toBeTruthy();
		expect(screen.getByText(/no OAuth sign-in is needed/i)).toBeTruthy();
	});

	it("generates Claude Code OAuth and token commands with the real URL", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Claude Code" }));
		const oauthCommand = `claude mcp add --transport http projektor "${MCP_URL}"`;
		expect(await screen.findByText(oauthCommand)).toBeTruthy();
		expect(screen.getByText("Verified")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
		expect(screen.queryByText("<MCP URL>")).toBeNull();

		fireEvent.click(screen.getByRole("radio", { name: "API token" }));
		const tokenCommand = `claude mcp add --transport http projektor "${MCP_URL}" --header "Authorization: Bearer <token>"`;
		expect(await screen.findByText(tokenCommand)).toBeTruthy();
		expect(screen.getByText(/Authorization: Bearer <token>/)).toBeTruthy();
	});

	it("generates Antigravity CLI OAuth and token commands with the real URL", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Antigravity CLI" }));
		const oauthCommand = `agy mcp add --type http projektor "${MCP_URL}"`;
		expect(await screen.findByText(oauthCommand)).toBeTruthy();
		expect(screen.getByText("Not verified")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
		expect(screen.getByText(/\[Auth Needed\]/)).toBeTruthy();
		expect(screen.getByText("Authenticate")).toBeTruthy();
		expect(screen.getByText(/agy mcp list/)).toBeTruthy();
		expect(screen.queryByText("<MCP URL>")).toBeNull();

		fireEvent.click(screen.getByRole("radio", { name: "API token" }));
		const tokenCommand = `agy mcp add --type http -H "Authorization: Bearer <token>" projektor "${MCP_URL}"`;
		expect(await screen.findByText(tokenCommand)).toBeTruthy();
		expect(screen.getByText(/~\/\.gemini\/config\/mcp_config\.json/)).toBeTruthy();
	});

	it("shows Other / custom URL, both sign-in options and the DCR note", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Other / custom" }));
		expect(await screen.findByText(MCP_URL)).toBeTruthy();
		expect(screen.getByText("Not verified")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Copy server URL" })).toBeTruthy();
		expect((screen.getByRole("radio", { name: "OAuth" }) as HTMLInputElement).checked).toBe(true);
		expect(screen.getByText(/does not support Dynamic Client Registration \(DCR\)/i)).toBeTruthy();
		expect(screen.getByText(/signs itself up with the server to get a client ID/i)).toBeTruthy();
		expect(screen.queryByText(/\(yet\)/i)).toBeNull();
		expect(screen.getByText(/Streamable HTTP/i)).toBeTruthy();
		expect(screen.getByText(/list_workspaces/)).toBeTruthy();

		fireEvent.click(screen.getByRole("radio", { name: "API token" }));
		expect(await screen.findByText("Authorization: Bearer <token>")).toBeTruthy();
		expect(screen.getByText(/custom header or secret setting/i)).toBeTruthy();
	});

	it("resets the sign-in method to OAuth when another client is selected", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
		await screen.findByText(`codex mcp add projektor --url "${MCP_URL}"`);
		fireEvent.click(screen.getByRole("radio", { name: "API token" }));
		await screen.findByText(
			`codex mcp add projektor --url "${MCP_URL}" --bearer-token-env-var PROJEKTOR_TOKEN`
		);
		fireEvent.click(screen.getByRole("radio", { name: "Antigravity CLI" }));
		expect((screen.getByRole("radio", { name: "OAuth" }) as HTMLInputElement).checked).toBe(true);
		expect(await screen.findByText(`agy mcp add --type http projektor "${MCP_URL}"`)).toBeTruthy();
	});

	it("shows a loading state and no copyable command until the URL arrives", () => {
		vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {})));
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
		expect(screen.getByText("Loading server URL…")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
		expect(screen.queryByText(/codex mcp add/)).toBeNull();
	});

	it("shows a failure message, retries, and then renders the command", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({
				ok: false,
				status: 500,
				json: () => Promise.resolve({ error: "boom" }),
			})
			.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ mcpUrl: MCP_URL }) });
		vi.stubGlobal("fetch", fetchMock);
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.getByText(/Couldn't load the server URL/i)).toBeTruthy();
		fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
		expect(screen.getByRole("alert")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText(`codex mcp add projektor --url "${MCP_URL}"`)).toBeTruthy();
		expect(screen.queryByRole("alert")).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("copies the server URL and confirms it", async () => {
		const writeText = stubClipboard();
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Claude app" }));
		await screen.findByText(MCP_URL);
		vi.useFakeTimers();
		const button = screen.getByRole("button", { name: "Copy server URL" });
		fireEvent.click(button);
		expect(writeText).toHaveBeenCalledWith(MCP_URL);
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByRole("button", { name: "Copy server URL" }).textContent).toBe("Copied");
		await vi.advanceTimersByTimeAsync(2000);
		expect(button.textContent).toBe("Copy");
	});

	it("copies the selected CLI command and resets after two seconds", async () => {
		const writeText = stubClipboard();
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
		const command = `codex mcp add projektor --url "${MCP_URL}"`;
		await screen.findByText(command);
		vi.useFakeTimers();
		const button = screen.getByRole("button", { name: "Copy command" });
		fireEvent.click(button);
		await vi.advanceTimersByTimeAsync(0);
		expect(button.textContent).toBe("Copied");
		expect(writeText).toHaveBeenCalledWith(command);
		await vi.advanceTimersByTimeAsync(2000);
		expect(button.textContent).toBe("Copy");
	});

	it("restarts the Copied timer on repeated clicks", async () => {
		const writeText = stubClipboard();
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
		await screen.findByText(`codex mcp add projektor --url "${MCP_URL}"`);
		vi.useFakeTimers();
		const button = screen.getByRole("button", { name: "Copy command" });
		fireEvent.click(button);
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(1500);
		expect(button.textContent).toBe("Copied");
		fireEvent.click(button);
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(1500);
		expect(button.textContent).toBe("Copied");
		await vi.advanceTimersByTimeAsync(500);
		expect(button.textContent).toBe("Copy");
		expect(writeText).toHaveBeenCalledTimes(2);
	});

	it("clears the Copied timer when unmounted", async () => {
		stubClipboard();
		stubFetch();
		const { unmount } = render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
		await screen.findByText(`codex mcp add projektor --url "${MCP_URL}"`);
		vi.useFakeTimers();
		const button = screen.getByRole("button", { name: "Copy command" });
		fireEvent.click(button);
		await vi.advanceTimersByTimeAsync(0);
		expect(button.textContent).toBe("Copied");
		expect(vi.getTimerCount()).toBe(1);
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("resets Copied when the client changes", async () => {
		stubClipboard();
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
		await screen.findByText(`codex mcp add projektor --url "${MCP_URL}"`);
		vi.useFakeTimers();
		const button = screen.getByRole("button", { name: "Copy command" });
		fireEvent.click(button);
		await vi.advanceTimersByTimeAsync(0);
		expect(button.textContent).toBe("Copied");
		fireEvent.click(screen.getByRole("radio", { name: "ChatGPT" }));
		const nextButton = screen.getByRole("button", { name: "Copy server URL" });
		expect(nextButton.textContent).toBe("Copy");
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(2000);
		expect(nextButton.textContent).toBe("Copy");
	});

	it("resets Copied when the auth method changes", async () => {
		stubClipboard();
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "Codex CLI" }));
		await screen.findByText(`codex mcp add projektor --url "${MCP_URL}"`);
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByRole("button", { name: "Copy command" }).textContent).toBe("Copied");
		fireEvent.click(screen.getByRole("radio", { name: "API token" }));
		expect(screen.getByRole("button", { name: "Copy command" }).textContent).toBe("Copy");
		expect(vi.getTimerCount()).toBe(0);
	});

	it("resets Copied when the URL changes", async () => {
		stubClipboard();
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ mcpUrl: MCP_URL }) })
			.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ mcpUrl: MCP_URL_2 }) });
		vi.stubGlobal("fetch", fetchMock);
		const { rerender } = render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		fireEvent.click(screen.getByRole("radio", { name: "ChatGPT" }));
		await screen.findByText(MCP_URL);
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole("button", { name: "Copy server URL" }));
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByRole("button", { name: "Copy server URL" }).textContent).toBe("Copied");
		rerender(<ConnectAgentGuide workspaceSlug="other-ws" />);
		expect(vi.getTimerCount()).toBe(0);
		expect(screen.getByText("Loading server URL…")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Copy server URL" })).toBeNull();
		vi.useRealTimers();
		expect(await screen.findByText(MCP_URL_2)).toBeTruthy();
		expect(screen.getByRole("button", { name: "Copy server URL" }).textContent).toBe("Copy");
	});
});

describe("ConnectAgentGuide — language changes", () => {
	afterEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		document.documentElement.removeAttribute("lang");
	});

	it("localizes the picker and guide, then updates in place", async () => {
		await setLocale("tr");
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);

		expect(screen.getByText("Hangi istemciyi kullanıyorsunuz?")).toBeTruthy();
		expect(screen.getByText("ChatGPT ve Codex")).toBeTruthy();
		fireEvent.click(screen.getByRole("radio", { name: "Claude uygulaması" }));
		expect(await screen.findByRole("heading", { name: "Claude uygulaması" })).toBeTruthy();
		await screen.findByText(MCP_URL);
		expect(screen.getByText("Doğrulandı")).toBeTruthy();
		expect(screen.getByText("Sunucu URL'si")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Sunucu URL'sini kopyala" })).toBeTruthy();
		expect(screen.getByText(/Settings → Connectors yolunu açın/)).toBeTruthy();

		await setLocale("en");
		expect(await screen.findByRole("heading", { name: "Claude app" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Copy server URL" })).toBeTruthy();
		expect(screen.getByText(/Open Settings → Connectors/)).toBeTruthy();
	});

	it("localizes the DCR note and sign-in labels for other clients", async () => {
		await setLocale("tr");
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);

		fireEvent.click(screen.getByRole("radio", { name: "Diğer / özel" }));
		await screen.findByText(MCP_URL);
		expect(screen.getByText(/Projektor, bir istemcinin sunucuya kendini kaydedip/)).toBeTruthy();
		expect(screen.getByText("Oturum açma yöntemi")).toBeTruthy();
		expect(screen.getByRole("radio", { name: "API token'ı" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Sunucu URL'sini kopyala" })).toBeTruthy();
	});
});
