import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetApiFetchStateForTests, apiFetch, PROJECTS_PATH as PATH } from "./api-client";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const base = readFileSync(join(__dirname, "../layouts/Base.astro"), "utf8");
const script = base.match(/define:vars=\{\{ early \}\}>([\s\S]*?)<\/script>/)?.[1] ?? "";

function sendEarly(slug = "") {
	new Function("early", script)({ path: PATH, slug });
}

describe("the early request", () => {
	const fetchMock = vi.fn();

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		__resetApiFetchStateForTests();
		fetchMock.mockReset().mockImplementation(async () => ok(["early"]));
		vi.stubGlobal("fetch", fetchMock);
	});
	afterEach(() => {
		delete window.__projektorEarly;
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("answers every part of the page that starts together from one request", async () => {
		sendEarly();
		expect(await apiFetch(PATH)).toEqual(["early"]);
		vi.advanceTimersByTime(900);
		expect(await apiFetch(PATH)).toEqual(["early"]);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("sends a new request once the page has started", async () => {
		sendEarly();
		await apiFetch(PATH);
		vi.advanceTimersByTime(1_000);
		fetchMock.mockImplementation(async () => ok(["new"]));
		expect(await apiFetch(PATH)).toEqual(["new"]);
	});

	it("ignores an answer nobody picked up in time", async () => {
		sendEarly();
		vi.advanceTimersByTime(15_000);
		fetchMock.mockImplementation(async () => ok(["new"]));
		expect(await apiFetch(PATH)).toEqual(["new"]);
	});

	it("ignores an answer from before a write", async () => {
		sendEarly();
		await apiFetch(PATH, { method: "POST", body: {} });
		fetchMock.mockImplementation(async () => ok(["new"]));
		expect(await apiFetch(PATH)).toEqual(["new"]);
	});

	it("keeps workspaces apart", async () => {
		sendEarly("one");
		fetchMock.mockImplementation(async () => ok(["two"]));
		expect(await apiFetch(PATH, { workspaceSlug: "two" })).toEqual(["two"]);
		expect(await apiFetch(PATH, { workspaceSlug: "one" })).toEqual(["early"]);
		expect(fetchMock.mock.calls[0][1].headers).toEqual({ "X-Workspace-Slug": "one" });
	});

	it.each([
		["a refusal", async () => new Response("no", { status: 401 })],
		["no connection", async () => Promise.reject(new TypeError("offline"))],
		["a sign-in page", async () => new Response("<html>", { status: 200 })],
	])("asks again after %s", async (_name, answer) => {
		fetchMock.mockImplementation(answer);
		sendEarly();
		fetchMock.mockImplementation(async () => ok(["new"]));
		expect(await apiFetch(PATH)).toEqual(["new"]);
	});

	it("is sent before the styles and scripts are asked for", () => {
		expect(base.indexOf("{{ early }}")).toBeLessThan(base.indexOf("<link"));
	});
});
