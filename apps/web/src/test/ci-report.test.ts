import { describe, expect, it } from "vitest";
import {
	CHECKS,
	type ReportInput,
	renderReport,
	type VitestJson,
} from "../../../../scripts/ci-report-lib.ts";

const ws = "/home/runner/work/projektor/projektor";

function run(overrides: Partial<ReportInput["run"]> = {}): ReportInput["run"] {
	return {
		eventName: "push",
		refType: "tag",
		refName: "v1.2.3",
		ref: "refs/tags/v1.2.3",
		sha: "abcdef1234567890",
		repository: "TAJD/projektor",
		serverUrl: "https://github.com",
		workspacePath: ws,
		...overrides,
	};
}

function allSteps(outcome: string): ReportInput["steps"] {
	return Object.fromEntries(CHECKS.map((c) => [c.id, { outcome }]));
}

function results(overrides: Partial<VitestJson> = {}): VitestJson {
	return {
		numTotalTests: 3,
		numPassedTests: 3,
		numFailedTests: 0,
		numPendingTests: 0,
		numTodoTests: 0,
		startTime: 1_000_000,
		success: true,
		testResults: [
			{
				name: `${ws}/apps/api/src/test/tags.test.ts`,
				status: "passed",
				endTime: 1_000_000 + 75_000,
				assertionResults: [
					{
						ancestorTitles: ["project tags | merge"],
						title: "a",
						fullName: "project tags | merge a",
						status: "passed",
					},
					{
						ancestorTitles: ["project tags | merge"],
						title: "b",
						fullName: "project tags | merge b",
						status: "passed",
					},
				],
			},
			{
				name: `${ws}/apps/api/src/test/auth.test.ts`,
				status: "passed",
				endTime: 1_000_000 + 2_000,
				assertionResults: [
					{
						ancestorTitles: [],
						title: "rejects a bad token",
						fullName: "rejects a bad token",
						status: "passed",
					},
				],
			},
		],
		...overrides,
	};
}

describe("renderReport", () => {
	it("explains a passing release gate: what each check does and why, with suite detail", () => {
		const md = renderReport({
			run: run(),
			steps: allSteps("success"),
			suites: {
				api: {
					results: results(),
					coverage: {
						total: {
							lines: { pct: 92.14 },
							statements: { pct: 89 },
							functions: { pct: 91.2 },
							branches: { pct: 79.33 },
						},
					},
				},
			},
			bundleMarkdown: "Initial load: **200 KiB** gzip\n\n| chunk | size |",
		});

		expect(md).toMatch(/^# Release gate for v1\.2\.3\n/);
		expect(md).toContain("published only if every check passes");
		expect(md).toContain("[`abcdef1`](https://github.com/TAJD/projektor/commit/abcdef1234567890)");
		expect(md).toContain(`**✅ All ${CHECKS.length} checks passed.**`);
		for (const check of CHECKS) {
			expect(md).toContain(`| **${check.title}** | ${check.what} | ${check.why} |`);
		}
		expect(md).toContain("| **API behaviour** |");
		expect(md).toContain("| ✅ Passed: 3 passed |");
		expect(md).toContain("## API behaviour: 3 tests in 2 files");
		expect(md).toContain("Runs in workerd");
		expect(md).toContain("Passed 3 · Failed 0 · Skipped 0 · Took 1m 15s");
		expect(md).toContain(
			"Code covered: lines 92.1% · statements 89.0% · functions 91.2% · branches 79.3%. The check fails if any of these falls below the floor set in `apps/api/vitest.config.mts`."
		);
		expect(md).toContain("<summary>What the 2 test files cover</summary>");
		const authRow = md.indexOf("| `apps/api/src/test/auth.test.ts` | 1 | rejects a bad token |");
		const tagsRow = md.indexOf("| `apps/api/src/test/tags.test.ts` | 2 | project tags \\| merge |");
		expect(authRow).toBeGreaterThan(-1);
		expect(tagsRow).toBeGreaterThan(authRow);
		expect(md).not.toContain("### Failures");
		expect(md).toContain("## Bundle size\n\nSizes are gzip.");
		expect(md).toContain("Initial load: **200 KiB** gzip\n\n| chunk | size |");
		expect(md).not.toContain("Vitest Test Report");
		expect(md).not.toContain("PROJ-");
	});

	it("names a pull request run", () => {
		const md = renderReport({
			run: run({
				eventName: "pull_request",
				refType: "branch",
				refName: "540/merge",
				ref: "refs/pull/540/merge",
			}),
			steps: allSteps("success"),
			suites: {},
		});
		expect(md).toMatch(/^# Checks for pull request #540\n/);
		expect(md).toContain("must pass before the pull request can merge into main");
	});

	it("reports a failed suite with its failing tests and the checks that did not run", () => {
		const steps = allSteps("skipped");
		for (const id of ["gen_docs", "lint", "type_check", "db_tests"])
			steps[id] = { outcome: "success" };
		steps.api_tests = { outcome: "failure" };
		const failing = results({
			numPassedTests: 1,
			numFailedTests: 2,
			success: false,
			testResults: [
				{
					name: `${ws}/apps/api/src/test/tags.test.ts`,
					status: "failed",
					endTime: 1_005_000,
					assertionResults: [
						{
							ancestorTitles: ["project tags"],
							title: "merges on rename",
							fullName: "project tags merges on rename",
							status: "failed",
							location: { line: 42, column: 3 },
							failureMessages: ["AssertionError: expected 2 to be 1\n    at tags.test.ts:42"],
						},
						{
							ancestorTitles: ["project tags"],
							title: "lists",
							fullName: "project tags lists",
							status: "passed",
						},
					],
				},
				{
					name: `${ws}/apps/api/src/test/broken.test.ts`,
					status: "failed",
					message: "Failed to load url ./missing\nstack",
					assertionResults: [],
				},
			],
		});

		const md = renderReport({ run: run(), steps, suites: { api: { results: failing } } });

		expect(md).toContain(
			`**❌ 1 of ${CHECKS.length} checks failed: API behaviour. 5 did not run.**`
		);
		expect(md).toContain("| ❌ Failed: 1 passed, 2 failed |");
		expect(md).toContain("| **Web build** |");
		expect(md).toMatch(/\| \*\*Web build\*\* \|.*\| ⏭️ Not run \|/);
		expect(md).toContain("### Failures");
		expect(md).toContain(
			"- **project tags merges on rename** in [`apps/api/src/test/tags.test.ts:42`](https://github.com/TAJD/projektor/blob/abcdef1234567890/apps/api/src/test/tags.test.ts#L42)\n  > AssertionError: expected 2 to be 1"
		);
		expect(md).toContain(
			"- [`apps/api/src/test/broken.test.ts`](https://github.com/TAJD/projektor/blob/abcdef1234567890/apps/api/src/test/broken.test.ts): Failed to load url ./missing"
		);
		expect(md).not.toContain("stack");
		expect(md).toContain("## Web interface\n\nRuns in Node with jsdom.");
		expect(md).toContain("_Not run, because an earlier check failed._");
	});

	it("says when a suite failed without recording results", () => {
		const steps = allSteps("success");
		steps.web_tests = { outcome: "failure" };
		const md = renderReport({ run: run(), steps, suites: {} });
		expect(md).toContain("_The suite failed before it recorded any results; see the step log._");
	});
});
