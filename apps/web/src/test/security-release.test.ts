import { describe, expect, it } from "vitest";
import {
	type Advisory,
	latestRelease,
	readAudit,
	releaseDue,
	releasePrState,
	renameUnreleased,
} from "../../../../scripts/security-release-lib.ts";

const audit = (...advisories: [id: string, severity: string][]) =>
	JSON.stringify({
		advisories: Object.fromEntries(
			advisories.map(([id, severity], i) => [
				i,
				{ github_advisory_id: id, module_name: "devalue", severity },
			])
		),
		metadata: { totalDependencies: 700 },
	});

const HIGH = readAudit(audit(["GHSA-high", "high"]));

const due = (overrides: Partial<Parameters<typeof releaseDue>[0]> = {}) =>
	releaseDue({
		lastTag: "v1.2.3",
		mainVersion: "1.2.3",
		openReleasePrs: [],
		released: HIGH,
		main: [],
		...overrides,
	});

describe("releaseDue", () => {
	it.each(["high", "critical"])("is due when a %s advisory is fixed", (severity) => {
		const released = readAudit(audit(["GHSA-a", severity]));
		expect(due({ released })).toEqual({
			due: true,
			reason: `fixed since v1.2.3: GHSA-a (devalue, ${severity})`,
		});
	});

	it("is not due when only medium and low advisories are fixed", () => {
		const released = readAudit(audit(["GHSA-m", "moderate"], ["GHSA-l", "low"]));
		expect(due({ released }).due).toBe(false);
	});

	it("is not due while the high is still on main", () => {
		expect(due({ main: HIGH }).due).toBe(false);
	});

	it("is not due for an advisory that is new on main", () => {
		const main: Advisory[] = readAudit(audit(["GHSA-new", "critical"]));
		expect(due({ released: [], main }).due).toBe(false);
	});

	it("is due for a fixed high even with another high new on main", () => {
		expect(due({ main: readAudit(audit(["GHSA-new", "high"])) }).due).toBe(true);
	});

	it("is not due while a release PR is open", () => {
		const result = due({ openReleasePrs: [7] });
		expect(result.due).toBe(false);
		expect(result.reason).toContain("release PR #7 is already open");
	});

	it("is not due when main's version is ahead of the last tag", () => {
		const result = due({ mainVersion: "1.2.10", lastTag: "v1.2.9" });
		expect(result.due).toBe(false);
		expect(result.reason).toContain("under way");
	});
});

describe("readAudit", () => {
	it.each([
		["empty", ""],
		["not JSON", "ERR_PNPM_AUDIT_BAD_RESPONSE"],
		["null", "null"],
		["a pnpm error", '{"error":{"code":"ECONNREFUSED"}}'],
		[
			"a pnpm error beside an empty report",
			'{"error":{},"advisories":{},"metadata":{"totalDependencies":1}}',
		],
		["no advisories field", '{"metadata":{"totalDependencies":1}}'],
		["no dependencies audited", '{"advisories":{},"metadata":{"totalDependencies":0}}'],
		[
			"an advisory without an id",
			'{"advisories":{"1":{"severity":"high"}},"metadata":{"totalDependencies":1}}',
		],
		[
			"an advisory without a severity",
			'{"advisories":{"1":{"github_advisory_id":"GHSA-a"}},"metadata":{"totalDependencies":1}}',
		],
	])("fails on %s output", (_name, output) => {
		expect(() => readAudit(output)).toThrow("could not be read");
	});
});

describe("latestRelease", () => {
	it("takes the highest version by number, ignoring pre-releases and other tags", () => {
		expect(latestRelease(["v0.9.0", "v0.10.0", "v0.11.0-rc.1", "nightly", ""])).toBe("v0.10.0");
	});
});

describe("releasePrState", () => {
	const REQUIRED = ["Test & type-check"];
	const check = { name: REQUIRED[0], app: "github-actions", status: "completed" };
	const state = (checks: (typeof check & { conclusion: string | null })[], headSha = "a") =>
		releasePrState({ headSha, checks }, "a", REQUIRED).action;

	it("merges, waits or is stuck according to the required checks", () => {
		expect(state([{ ...check, conclusion: "success" }])).toBe("merge");
		expect(state([])).toBe("wait");
		expect(state([{ ...check, status: "queued", conclusion: null }])).toBe("wait");
		expect(state([{ ...check, conclusion: "failure" }])).toBe("stuck");
	});

	it("is stuck when the head is not the commit it opened the PR with", () => {
		expect(state([{ ...check, conclusion: "success" }], "b")).toBe("stuck");
	});
});

describe("renameUnreleased", () => {
	it.each(["\n", "\r\n"])("names the Unreleased heading, keeping %j line endings", (eol) => {
		const page = ["intro", "", "## Unreleased", "", "- change", "## v1.0.0"].join(eol);
		expect(renameUnreleased(page, "1.1.0")).toBe(page.replace("## Unreleased", "## v1.1.0"));
	});

	it("changes nothing without the heading", () => {
		const page = "Unreleased work\n\n### Unreleased\n\n## Unreleased features\n\n## v1.0.0\n";
		expect(renameUnreleased(page, "1.1.0")).toBe(page);
	});
});
