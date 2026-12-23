import { describe, expect, it } from "vitest";
import { decide, type PullRequest } from "../../../../scripts/dependabot-merge-lib.ts";

const REQUIRED = ["Test & type-check", "Browser tests (desktop, chromium)"];
const NOW = new Date("2026-01-02T00:00:00Z");

// The shape of a real security update commit: no `update-type`.
const message = `chore(deps): bump astro from 7.3.8 to 7.4.7

Bumps [astro](https://github.com/withastro/astro/tree/HEAD/packages/astro) from 7.3.8 to 7.4.7.
- [Commits](https://github.com/withastro/astro/commits/astro@7.4.7/packages/astro)

---
updated-dependencies:
- dependency-name: astro
  dependency-version: 7.4.7
  dependency-type: direct:production
...

Signed-off-by: dependabot[bot] <support@github.com>`;

const grouped = (second: string) => `chore(deps): bump the npm_and_yarn group with 2 updates

Bumps the npm_and_yarn group with 2 updates: [astro](https://x) and [@scope/lib](https://y).

Updates \`astro\` from 7.3.8 to 7.4.7
- [Commits](https://x)

Updates \`@scope/lib\` from 1.2.0 to ${second}
- [Commits](https://y)

---
updated-dependencies:
- dependency-name: astro
  dependency-version: 7.4.7
  dependency-type: direct:production
  dependency-group: npm_and_yarn
- dependency-name: "@scope/lib"
  dependency-version: ${second}
  dependency-type: indirect
  dependency-group: npm_and_yarn
...`;

const commit = (overrides: Partial<PullRequest["commits"][number]> = {}) => ({
	sha: "head",
	authorLogin: "dependabot[bot]",
	committerLogin: "web-flow",
	verified: true,
	message,
	...overrides,
});

const passed = REQUIRED.map((name) => ({
	name,
	app: "github-actions",
	status: "completed",
	conclusion: "success",
}));

function pr(overrides: Partial<PullRequest> = {}): PullRequest {
	const commits = overrides.commits ?? [commit()];
	const files = overrides.files ?? ["apps/web/package.json", "pnpm-lock.yaml"];
	return {
		authorLogin: "dependabot[bot]",
		sameRepo: true,
		createdAt: "2026-01-01T00:00:00Z",
		draft: false,
		mergeable: true,
		headSha: "head",
		commitCount: commits.length,
		fileCount: files.length,
		checks: passed,
		...overrides,
		commits,
		files,
	};
}

const run = (overrides: Partial<PullRequest> = {}) => decide(pr(overrides), REQUIRED, NOW);
const OLD = "2025-12-20T00:00:00Z";

describe("decide", () => {
	it("merges a green patch or minor update", () => {
		expect(run()).toEqual({ action: "merge", reasons: [], packages: ["astro"] });
	});

	it.each([
		["another author", { authorLogin: "someone" }],
		["a fork branch", { sameRepo: false }],
		["a commit by someone else", { commits: [commit({ sha: "a" }), commit({ authorLogin: "x" })] }],
		["a commit someone else committed", { commits: [commit({ committerLogin: "x" })] }],
		["an unsigned commit", { commits: [commit({ verified: false })] }],
		["commits it could not all read", { commitCount: 2 }],
	])("ignores %s", (_name, overrides) => {
		expect(run(overrides).action).toBe("ignore");
	});

	it("merges a grouped update with no major change", () => {
		const result = run({ commits: [commit({ message: grouped("1.3.0") })] });
		expect(result.action).toBe("merge");
		expect(result.packages).toEqual(["astro", "@scope/lib"]);
	});

	it("is stuck on a grouped update containing one major change", () => {
		const result = run({ commits: [commit({ message: grouped("2.0.0") })] });
		expect(result).toMatchObject({
			action: "stuck",
			reasons: ["major version change: @scope/lib"],
		});
	});

	it("is stuck when Dependabot labels an update semver-major", () => {
		const labelled = message.replace(
			"direct:production",
			"direct:production\n  update-type: version-update:semver-major"
		);
		expect(run({ commits: [commit({ message: labelled })] }).action).toBe("stuck");
	});

	it.each([
		["there is no metadata", "chore: bump astro"],
		["a package has no from/to versions", grouped("1.3.0").replace("Updates `@scope/lib`", "Has")],
		["a version is not a number", message.replace("to 7.4.7.", "to latest.")],
	])("is stuck when %s", (_name, text) => {
		expect(run({ commits: [commit({ message: text })] })).toMatchObject({
			action: "stuck",
			reasons: ["update metadata could not be read"],
		});
	});

	it.each([
		["another file", { files: ["pnpm-lock.yaml", ".github/workflows/ci.yml"] }],
		["a look-alike file", { files: ["evil-package.json"] }],
		["a lockfile in a subfolder", { files: ["apps/web/pnpm-lock.yaml"] }],
		["files it could not all read", { fileCount: 3 }],
	])("is stuck on %s", (_name, overrides) => {
		expect(run(overrides).action).toBe("stuck");
	});

	it("is stuck on a failed required check, even with others missing", () => {
		const result = run({ checks: [{ ...passed[0], conclusion: "failure" }] });
		expect(result.action).toBe("stuck");
		expect(result.reasons[0]).toBe('required check "Test & type-check" ended as failure');
	});

	it("does not count a skipped required check as success", () => {
		expect(run({ checks: [passed[0], { ...passed[1], conclusion: "skipped" }] }).action).toBe(
			"stuck"
		);
	});

	it.each([
		["a required check is missing", { checks: [passed[0]] }],
		["a check comes from another app", { checks: [passed[0], { ...passed[1], app: "other" }] }],
		["it conflicts", { mergeable: false }],
		["mergeability is unknown", { mergeable: null }],
		["it is a draft", { draft: true }],
		["the head moved", { headSha: "newer" }],
	])("waits when %s, and is stuck after 3 days", (_name, overrides) => {
		expect(run(overrides).action).toBe("wait");
		expect(run({ ...overrides, createdAt: OLD }).action).toBe("stuck");
	});

	it.each([
		["on its own", [passed[0], { ...passed[1], status: "in_progress" }]],
		["while another is missing", [{ ...passed[1], status: "queued" }]],
	])("never calls an old PR stuck while a check is running %s", (_name, checks) => {
		expect(run({ checks, createdAt: OLD }).action).toBe("wait");
	});

	it("is stuck when only one of several commits has unreadable metadata", () => {
		const commits = [commit({ sha: "a", message: "chore: bump" }), commit()];
		expect(run({ commits })).toMatchObject({
			action: "stuck",
			reasons: ["update metadata could not be read"],
		});
	});

	it("still merges an old PR once it is green", () => {
		expect(run({ createdAt: OLD }).action).toBe("merge");
	});
});
