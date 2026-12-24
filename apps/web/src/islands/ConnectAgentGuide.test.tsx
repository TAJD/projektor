import { fireEvent, render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import ConnectAgentGuide from "./ConnectAgentGuide";

const MCP_URL = "https://projektor.example.workers.dev/mcp/w1";

function stubFetch(mcpUrl = MCP_URL) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ mcpUrl }) })
	);
}

describe("ConnectAgentGuide", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("renders nothing without a workspace slug", () => {
		const { container } = render(<ConnectAgentGuide />);
		expect(container.textContent).toBe("");
	});

	it("shows client-neutral steps before the server URL loads", () => {
		vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {})));
		const { container } = render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		const steps = container.querySelector("ol") as HTMLOListElement;
		expect(within(steps).getByText(/Copy the MCP server URL/i)).toBeTruthy();
		expect(within(steps).getByText(/add a remote MCP server/i)).toBeTruthy();
		expect(within(steps).getAllByText(/Streamable HTTP/i).length).toBeGreaterThan(0);
		expect(within(steps).getByText(/Choose how to sign in/i)).toBeTruthy();
		expect(within(steps).getByText(/Check the connection/i)).toBeTruthy();
		expect(screen.getByText(/Loading server URL/i)).toBeTruthy();
	});

	it("keeps client menu paths out of the shared steps", async () => {
		stubFetch();
		const { container } = render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		await screen.findByText(MCP_URL);
		const steps = container.querySelector("ol") as HTMLOListElement;
		expect(within(steps).queryByText(/Add custom connector/i)).toBeNull();
		expect(within(steps).queryByText(/Settings → Connectors/i)).toBeNull();
		expect(within(steps).queryByText(/Claude/i)).toBeNull();
	});

	it("copies the server URL and confirms it", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		await screen.findByText(MCP_URL);
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
		expect(writeText).toHaveBeenCalledWith(MCP_URL);
	});

	it("returns the Copy button from Copied to Copy after a couple of seconds", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		await screen.findByText(MCP_URL);
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
		await vi.advanceTimersByTimeAsync(2000);
		expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
	});

	it("restarts the Copied timer when the Copy button is clicked again", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		await screen.findByText(MCP_URL);
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(1500);
		fireEvent.click(screen.getByRole("button", { name: "Copied" }));
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(1500);
		expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
		await vi.advanceTimersByTimeAsync(500);
		expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
		expect(writeText).toHaveBeenCalledTimes(2);
	});

	it("clears the Copied timer when unmounted", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		stubFetch();
		const { unmount } = render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		await screen.findByText(MCP_URL);
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
		expect(vi.getTimerCount()).toBe(1);
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("resets Copied when the workspace changes", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		stubFetch();
		const { rerender } = render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		await screen.findByText(MCP_URL);
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
		rerender(<ConnectAgentGuide workspaceSlug="other-ws" />);
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
		await vi.advanceTimersByTimeAsync(2000);
		expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
	});

	it("shows a failure message and retries loading the server URL", async () => {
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
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText(MCP_URL)).toBeTruthy();
		expect(screen.queryByRole("alert")).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("explains both the OAuth and custom-header sign-in paths", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		expect(await screen.findByText(/supports OAuth/i)).toBeTruthy();
		expect(screen.getByText(/custom authorization headers/i)).toBeTruthy();
		expect(screen.getAllByText(/Authorization: Bearer/i).length).toBeGreaterThan(0);
	});

	it("shows how to verify the connection with list_workspaces", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		expect(await screen.findByText(/list_workspaces/)).toBeTruthy();
		expect(screen.getByText(/read-only call/i)).toBeTruthy();
	});

	it("separates verified client walkthroughs from untested clients", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		expect(
			await screen.findByText(/Claude app, Claude Code and ChatGPT \(verified\)/i)
		).toBeTruthy();
		expect(screen.getByText(/Other \/ custom client/i)).toBeTruthy();
		expect(screen.getByText(/have not been verified/i)).toBeTruthy();
		expect(screen.getByText(/does not support Dynamic Client Registration \(DCR\)/i)).toBeTruthy();
		expect(screen.getByText(/signs itself up with the server to get a client ID/i)).toBeTruthy();
		expect(screen.queryByText(/\(yet\)/i)).toBeNull();
	});

	it("shows a concise verified ChatGPT Plugins walkthrough", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		expect(await screen.findByText(/Add custom MCP server/i)).toBeTruthy();
		expect(screen.getByText(/Create as a plugin/i)).toBeTruthy();
		expect(screen.queryByText(/CIMD|RBAC|Client ID Metadata Document/i)).toBeNull();
	});

	it("shows the Codex CLI walkthrough as not verified", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		const summary = await screen.findByText(/Codex CLI \(not verified\)/i);
		const codex = summary.closest("details") as HTMLDetailsElement;
		expect(within(codex).getByText(/codex mcp add projektor --url/)).toBeTruthy();
		expect(within(codex).getByText(/codex mcp login projektor/)).toBeTruthy();
		expect(within(codex).getByText(/--bearer-token-env-var/)).toBeTruthy();
		expect(within(codex).getByText(/bearer_token_env_var/)).toBeTruthy();
		expect(within(codex).getByText("/mcp")).toBeTruthy();
		expect(within(codex).getByText(/has not been checked against projektor/i)).toBeTruthy();
	});

	it("shows the Antigravity CLI walkthrough as not verified", async () => {
		stubFetch();
		render(<ConnectAgentGuide workspaceSlug="my-ws" />);
		const summary = await screen.findByText(/Antigravity CLI \(not verified\)/i);
		const antigravity = summary.closest("details") as HTMLDetailsElement;
		expect(within(antigravity).getByText(/agy mcp add --type http projektor/)).toBeTruthy();
		expect(within(antigravity).getByText(/\[Auth Needed\]/)).toBeTruthy();
		expect(within(antigravity).getByText("Authenticate")).toBeTruthy();
		expect(within(antigravity).getByText(/-H "Authorization: Bearer/)).toBeTruthy();
		expect(within(antigravity).getByText(/~\/\.gemini\/config\/mcp_config\.json/)).toBeTruthy();
		expect(within(antigravity).getByText(/agy mcp list/)).toBeTruthy();
		expect(within(antigravity).getByText(/has not been checked against projektor/i)).toBeTruthy();
	});
});
