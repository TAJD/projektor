import { fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import FeedbackSourceSettings, { type FeedbackSource } from "./FeedbackSourceSettings";

const SOURCE: FeedbackSource = {
	id: "s1",
	name: "Onboarding survey",
	description: "post-signup",
	isActive: true,
	allowedOrigins: ["https://app.example"],
	tokenPreview: "fbk_…a1b2",
	createdAt: 1000,
	revokedAt: null,
};

function stubFetch() {
	const fetchMock = vi.fn().mockImplementation((url: string, _init?: RequestInit) => {
		const u = String(url);
		if (u.includes("/rotate")) {
			return Promise.resolve({
				ok: true,
				json: () => Promise.resolve({ token: "fbk_rotated_token" }),
			});
		}
		return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

function renderSettings(source: FeedbackSource = SOURCE, onChanged = vi.fn()) {
	render(
		<FeedbackSourceSettings
			source={source}
			projectId="p1"
			workspaceSlug="my-ws"
			onChanged={onChanged}
		/>
	);
	return onChanged;
}

function bodyOf(fetchMock: ReturnType<typeof stubFetch>, method: string) {
	const call = fetchMock.mock.calls.find((c) => c[1]?.method === method);
	return call?.[1]?.body ? JSON.parse(String(call[1].body)) : undefined;
}

describe("FeedbackSourceSettings", () => {
	it("shows the token hint, origins and the setup snippet with a placeholder token", () => {
		stubFetch();
		renderSettings();
		expect(screen.getByText("fbk_…a1b2")).toBeTruthy();
		expect((screen.getByLabelText("Allowed origins") as HTMLTextAreaElement).value).toBe(
			"https://app.example"
		);
		expect(screen.getByText(/Bearer YOUR_SOURCE_TOKEN/)).toBeTruthy();
		expect(screen.getByText(`${window.location.origin}/api/feedback/submit`)).toBeTruthy();
	});

	it("explains a missing hint on a source minted before hints existed", () => {
		stubFetch();
		renderSettings({ ...SOURCE, tokenPreview: null });
		expect(screen.getByText(/rotate to see one/i)).toBeTruthy();
	});

	it("saves only the changed fields, clearing origins with null", async () => {
		const fetchMock = stubFetch();
		const onChanged = renderSettings();
		const save = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
		expect(save.disabled).toBe(true);

		fireEvent.input(screen.getByLabelText(/^Name/), { target: { value: "Renamed" } });
		fireEvent.input(screen.getByLabelText("Allowed origins"), { target: { value: "  " } });
		fireEvent.click(save);

		await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
		expect(bodyOf(fetchMock, "PATCH")).toEqual({ name: "Renamed", allowedOrigins: null });
		expect(await screen.findByText("Saved.")).toBeTruthy();
	});

	it("shows the server's reason when an origin is refused", async () => {
		const reason = "Enter each origin as a full http(s) URL, e.g. https://app.example.com";
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json(
					{ error: { formErrors: [], fieldErrors: { allowedOrigins: [reason] } } },
					{ status: 400 }
				)
			)
		);
		renderSettings();
		fireEvent.input(screen.getByLabelText("Allowed origins"), { target: { value: "acme.test" } });
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		expect((await screen.findByRole("alert")).textContent).toBe(reason);
	});

	it("Pause PATCHes isActive false", async () => {
		const fetchMock = stubFetch();
		const onChanged = renderSettings();
		fireEvent.click(screen.getByRole("button", { name: "Pause source" }));
		await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
		expect(bodyOf(fetchMock, "PATCH")).toEqual({ isActive: false });
	});

	it("a paused source says so and offers Resume", () => {
		stubFetch();
		renderSettings({ ...SOURCE, isActive: false });
		expect(screen.getByText(/Paused: submissions are rejected/)).toBeTruthy();
		expect(screen.getByRole("button", { name: "Resume source" })).toBeTruthy();
	});

	it("rotating requires confirmation, then shows the new raw token in the snippet", async () => {
		stubFetch();
		renderSettings();
		fireEvent.click(screen.getByRole("button", { name: "Rotate token…" }));
		expect(screen.getByText(/current token stops working/i)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Rotate token" }));
		expect(await screen.findByText("fbk_rotated_token")).toBeTruthy();
		expect(screen.getByText(/Bearer fbk_rotated_token/)).toBeTruthy();
		expect(screen.getByText(/shown only once/i)).toBeTruthy();
	});

	it("revoking asks for confirmation; Cancel sends nothing", () => {
		const fetchMock = stubFetch();
		renderSettings();
		fireEvent.click(screen.getByRole("button", { name: "Revoke source…" }));
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(fetchMock.mock.calls.some((c) => c[1]?.method === "DELETE")).toBe(false);
	});

	it("confirming revoke DELETEs the source and calls onChanged", async () => {
		const fetchMock = stubFetch();
		const onChanged = renderSettings();
		fireEvent.click(screen.getByRole("button", { name: "Revoke source…" }));
		fireEvent.click(screen.getByRole("button", { name: "Revoke source" }));
		await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
		expect(fetchMock.mock.calls.some((c) => c[1]?.method === "DELETE")).toBe(true);
	});

	it("a revoked source is read-only", () => {
		stubFetch();
		renderSettings({ ...SOURCE, revokedAt: 2000 });
		expect(screen.getByText(/can't accept submissions/)).toBeTruthy();
		expect(screen.queryByRole("button", { name: /Save changes|Pause|Rotate|Revoke/ })).toBeNull();
		expect(screen.getByText("https://app.example")).toBeTruthy();
	});

	it("shows the API error when a change fails", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: false,
				status: 409,
				json: () => Promise.resolve({ error: "revoked" }),
			})
		);
		renderSettings();
		fireEvent.click(screen.getByRole("button", { name: "Pause source" }));
		expect(await screen.findByRole("alert")).toBeTruthy();
	});
});
