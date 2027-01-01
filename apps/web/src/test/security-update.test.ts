import { expect, it, describe as suite } from "vitest";
import {
	addedVersions,
	describe,
	type Finding,
	fixed,
	improves,
	indirectFindings,
	modulesOf,
	parentsOf,
} from "../../../../scripts/security-update-lib.ts";

const finding = (module: string, version: string, advisory = `GHSA-${module}`): Finding => ({
	advisory,
	module,
	version,
	severity: "moderate",
	patched: ">=9.0.0",
	path: ["apps__web", `${module}-parent`, module],
});

const audit = (path: string) =>
	JSON.stringify({
		advisories: {
			1: {
				github_advisory_id: "GHSA-glob",
				module_name: "glob",
				severity: "moderate",
				patched_versions: ">=9.0.0",
				findings: [{ version: "8.0.0", paths: [path] }],
			},
		},
		metadata: { totalDependencies: 700 },
	});

suite("indirectFindings", () => {
	it("reads a package that another package brings in", () => {
		expect(indirectFindings(audit("apps__web>glob-parent>glob"))).toEqual([
			finding("glob", "8.0.0"),
		]);
	});

	it("leaves our own dependencies to Dependabot", () => {
		expect(indirectFindings(audit("apps__web>glob"))).toEqual([]);
	});

	it("does not read a failed audit as having nothing to fix", () => {
		expect(() => indirectFindings('{"error":{"code":"ERR"}}')).toThrow("could not be read");
	});
});

suite("improves", () => {
	const glob = finding("glob", "8.0.0");
	const semver = finding("semver", "6.3.1");

	it("accepts an update that fixes something", () => {
		expect(improves([glob, semver], [glob])).toBe(true);
		expect(fixed([glob, semver], [glob])).toEqual(["GHSA-semver semver@6.3.1"]);
	});

	it("refuses one that fixes nothing", () => {
		expect(improves([glob], [glob])).toBe(false);
	});

	it("refuses one that only moves to another vulnerable version", () => {
		expect(improves([glob], [finding("glob", "8.0.1")])).toBe(false);
	});

	it("refuses one that fixes two advisories but brings in a new one", () => {
		expect(improves([glob, semver], [finding("katex", "0.16.0")])).toBe(false);
	});
});

it("names each package and its parents once", () => {
	const both = [finding("glob", "8.0.0"), finding("glob", "8.0.0", "GHSA-other")];
	expect(modulesOf(both)).toEqual(["glob"]);
	expect(parentsOf(both, "glob")).toEqual(["glob-parent"]);
});

it("says what is needed and who uses it", () => {
	expect(describe(finding("glob", "8.0.0"))).toBe(
		"- glob 8.0.0 (moderate, GHSA-glob): needs >=9.0.0. Used through apps__web > glob-parent > glob"
	);
});

suite("addedVersions", () => {
	const lockfile = (...packages: string[]) =>
		`lockfileVersion: '9.0'\n\npackages:\n\n${packages
			.map((p) => `  ${p}:\n    resolution: {integrity: sha512-x}\n\n`)
			.join("")}snapshots:\n\n  ignored@1.0.0: {}\n`;

	it("lists only the versions that are new, scoped or not", () => {
		const before = lockfile("semver@6.3.1", "'@vitest/mocker@4.1.11'", "glob@11.1.0");
		const after = lockfile("semver@6.3.2", "'@vitest/mocker@4.1.12'", "glob@11.1.0");
		expect(addedVersions(before, after)).toEqual([
			{ name: "semver", version: "6.3.2" },
			{ name: "@vitest/mocker", version: "4.1.12" },
		]);
	});

	it("does not read an unknown lockfile as having nothing new", () => {
		expect(() => addedVersions("", "")).toThrow("no packages found");
	});
});
