import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import releaseYml from "../../../../.github/workflows/release.yml?raw";
import {
	decide,
	manifestChanges,
	type Packument,
	readLockfile,
	type Sources,
	satisfies,
	tarFiles,
} from "../../../../scripts/release-approval-lib.ts";
import type { Advisory } from "../../../../scripts/security-release-lib.ts";

const NOW = new Date("2026-06-10T00:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

function tarball(files: Record<string, string>) {
	const blocks = Object.entries(files).flatMap(([name, content]) => {
		const header = Buffer.alloc(512);
		header.write(`package/${name}`, 0);
		header.write(Buffer.byteLength(content).toString(8).padStart(11, "0"), 124);
		header.write("0", 156);
		const body = Buffer.alloc(Math.ceil(Buffer.byteLength(content) / 512) * 512);
		body.write(content);
		return [header, body];
	});
	return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

interface Published {
	age?: number;
	scripts?: Record<string, string>;
	files?: Record<string, string>;
}

const pack = (name: string, version: string, { scripts, files }: Published = {}) =>
	tarball({ "package.json": JSON.stringify({ name, version, scripts }), ...files });

const integrity = (buffer: Buffer) =>
	`sha512-${createHash("sha512").update(buffer).digest("base64")}`;

const url = (name: string, version: string) =>
	`https://registry.npmjs.org/${name}/-/${version}.tgz`;

/** A release of one dependency moving from `from` to `to`. Each option breaks one thing. */
interface Release {
	from?: string;
	to?: string;
	published?: Record<string, Published>;
	lockEntry?: string;
	lockExtra?: string;
}

function world(release: Release = {}, overrides: Partial<Sources> = {}): Sources {
	const { from = "1.0.0", to = "1.0.1", published = {} } = release;
	const hash = (name: string, version: string) =>
		integrity(pack(name, version, name === "lib" ? published[version] : {}));
	const lock = (version: string, entry?: string) =>
		[
			"lockfileVersion: '9.0'",
			"",
			"importers:",
			"",
			"  apps/api:",
			"    dependencies:",
			"      lib:",
			`        specifier: ^${version}`,
			`        version: ${version}`,
			"      other:",
			"        specifier: 1.0.0",
			"        version: 1.0.0",
			"",
			"packages:",
			"",
			`  lib@${version}:`,
			`    resolution: ${entry ?? `{integrity: ${hash("lib", version)}}`}`,
			"    engines: {node: '>=18'}",
			"",
			...["dep", "other"].flatMap((name) => [
				`  ${name}@1.0.0:`,
				`    resolution: {integrity: ${hash(name, "1.0.0")}}`,
				"",
			]),
			"snapshots:",
			"",
			`  lib@${version}:`,
			"    dependencies:",
			"      dep: 1.0.0",
			"",
			"  dep@1.0.0: {}",
			"",
			"  other@1.0.0: {}",
			"",
		].join("\n");
	const manifest = (version: string) => `{"dependencies":{"lib":"^${version}","other":"1.0.0"}}`;
	const files: Record<string, string> = {
		"refs/tags/v1.2.3:pnpm-lock.yaml": lock(from),
		"refs/tags/v1.2.4:pnpm-lock.yaml": lock(to, release.lockEntry) + (release.lockExtra ?? ""),
		"refs/tags/v1.2.3:apps/api/package.json": manifest(from),
		"refs/tags/v1.2.4:apps/api/package.json": manifest(to),
		"refs/tags/v1.2.4:package.json": "{}",
	};
	const record = (name: string, version: string): NonNullable<Packument["versions"]>[string] => ({
		dependencies: name === "lib" ? { dep: "^1.0.0" } : {},
		dist: { integrity: hash(name, version), tarball: url(name, version) },
	});
	const packumentOf = (name: string): Packument => {
		const versions = name === "lib" ? [from, to] : ["1.0.0"];
		return {
			time: Object.fromEntries(versions.map((v) => [v, daysAgo(published[v]?.age ?? 30)])),
			versions: Object.fromEntries(versions.map((v) => [v, record(name, v)])),
		};
	};
	const advisory: Advisory = { id: "GHSA-fixed", module: "lib", severity: "high" };
	const change = { status: "M", oldMode: "100644", newMode: "100644" };
	return {
		event: "push",
		refType: "tag",
		tag: "v1.2.4",
		now: NOW,
		tags: () => ["v1.2.2", "v1.2.3", "v1.2.4", "v1.3.0", "v1.2.4-rc.1", ""],
		onMain: () => true,
		commit: () => "abc",
		releaseDeployments: async () => [{ sha: "abc", succeeded: true }],
		published: async () => true,
		autoDeployments: async () => [{ created_at: daysAgo(1.1) }],
		changes: () => [
			{ ...change, path: "pnpm-lock.yaml" },
			{ ...change, path: "apps/api/package.json" },
			{ ...change, path: "apps/docs/src/content/docs/agents/mcp-changes.md" },
		],
		show: (ref, path) => {
			const file = files[`${ref}:${path}`];
			if (file === undefined) throw new Error(`no ${path} at ${ref}`);
			return file;
		},
		audit: (ref) => (ref === "refs/tags/v1.2.3" ? [advisory] : []),
		packument: async (name) => packumentOf(name),
		tarball: async (address) => {
			const [name, , file] = address.slice("https://registry.npmjs.org/".length).split("/");
			const version = file.slice(0, -4);
			return pack(name, version, name === "lib" ? published[version] : {});
		},
		...overrides,
	};
}

const failed = async (sources: Sources) =>
	(await decide(sources)).rules.filter((r) => !r.pass).map((r) => r.name[0]);

const reason = async (sources: Sources, rule: number) =>
	(await decide(sources)).rules[rule - 1].reason;

const fail = () => {
	throw new Error("unreadable");
};

describe("decide", () => {
	it("is automatic when every rule passes", async () => {
		const result = await decide(world());
		expect(result.rules.filter((r) => !r.pass)).toEqual([]);
		expect(result.auto).toBe(true);
	});

	it("is not automatic when any rule fails", async () => {
		expect((await decide(world({}, { event: "workflow_dispatch" }))).auto).toBe(false);
	});
});

describe("rule 1", () => {
	it.each<[string, Partial<Sources>, string]>([
		["started by hand", { event: "workflow_dispatch" }, "not started by a tag push"],
		["tagged off main", { onMain: () => false }, "v1.2.4 is not on main"],
		["after a tag that moved", { commit: () => "def" }, "moved since it was published"],
		[
			"after a release with no recorded deployment",
			{ releaseDeployments: async () => [] },
			"no successful release deployment",
		],
		[
			"after a release that never succeeded",
			{ releaseDeployments: async () => [{ sha: "abc", succeeded: false }] },
			"no successful release deployment",
		],
		[
			"with unreadable release deployments",
			{ releaseDeployments: async () => fail() },
			"unreadable",
		],
		["with main unreadable", { onMain: () => fail() }, "unreadable"],
		["a branch push", { refType: "branch" }, "not started by a tag push"],
		[
			"a skipped patch number",
			{ tags: () => ["v1.2.2"] },
			"v1.2.4 is not the next patch after v1.2.2",
		],
		["after a minor release", { tags: () => ["v1.1.3"] }, "not the next patch"],
		["after a tag nobody approved", { published: async () => false }, "never published"],
		[
			"within a day of another automatic release",
			{ autoDeployments: async () => [{ created_at: daysAgo(0.9) }] },
			"another automatic release",
		],
		["with a deployment of unknown time", { autoDeployments: async () => [{}] }, "unknown time"],
		["with unreadable deployments", { autoDeployments: async () => fail() }, "unreadable"],
		["with an unreadable release", { published: async () => fail() }, "unreadable"],
	])("fails alone for a release %s", async (_name, overrides, why) => {
		const sources = world({}, overrides);
		// The other rules compare with the last release, so keep its files readable.
		const show = world().show;
		sources.show = (ref, path) => show(ref.replace(/v1\.(2\.2|1\.3)$/, "v1.2.3"), path);
		sources.audit = (ref) => world().audit(ref.replace(/v1\.(2\.2|1\.3)$/, "v1.2.3"));
		expect(await failed(sources)).toEqual(["1"]);
		expect(await reason(sources, 1)).toContain(why);
	});

	it("fails every rule when the tags can't be read", async () => {
		expect(await failed(world({}, { tags: fail }))).toEqual(["1", "2", "3", "4"]);
	});

	it.each(["main", "v1.2.4-rc.1", ""])("fails for the ref %j", async (tag) => {
		expect(await failed(world({}, { tag }))).toContain("1");
	});
});

describe("rule 2", () => {
	const changed = (path: string, extra: object = {}) =>
		world(
			{},
			{
				changes: () => [{ path, status: "M", oldMode: "100644", newMode: "100644", ...extra }],
			}
		);

	it.each([
		"README.md",
		"docs/images/board.png",
		"apps/docs/astro.config.mjs",
		"apps/api/src/test/issues.test.ts",
		"apps/web/src/test/release-approval.test.ts",
		"apps/web/src/islands/WikiPage.test.tsx",
		"apps/web/e2e/board.spec.ts",
		"packages/db/src/test/migrations.test.ts",
		".github/workflows/docs.yml",
	])("allows %s", async (path) => {
		expect(await failed(changed(path))).toEqual([]);
	});

	it.each([
		".github/workflows/release.yml",
		".github/workflows/ci.yml",
		".github/workflows/dependabot-merge.yml",
		".github/workflows/release-prepare.yml",
		".github/workflows/release-tag.yml",
		"scripts/release-approval.ts",
		"scripts/release-approval-lib.ts",
		"scripts/security-audit.ts",
		"scripts/security-release-lib.ts",
		"scripts/dependabot-merge-lib.ts",
		"scripts/automation-api.ts",
		"scripts/build-release.sh",
		"scripts/demo/seed.mjs",
		"packages/db/migrations/0095_x.sql",
		"apps/api/src/index.ts",
		"apps/web/src/pages/board.test.ts",
		"apps/web/public/a.test.ts",
		"apps/web/astro.config.mjs",
		"patches/lib.patch",
		"pnpm-workspace.yaml",
		".npmrc",
		"apps/docs/.npmrc",
		"apps/docs/binding.gyp",
		"apps/api/src/test/.pnpmfile.cjs",
		"something-new/file",
	])("fails alone for %s", async (path) => {
		const sources = changed(path);
		expect(await failed(sources)).toEqual(["2"]);
		expect(await reason(sources, 2)).toBe(`${path} is not on the allow list`);
	});

	it.each([
		["a symlink", { newMode: "120000" }, "not a regular file"],
		["a submodule", { newMode: "160000" }, "not a regular file"],
	])("fails for %s among the docs", async (_name, extra, why) => {
		expect(await reason(changed("apps/docs/x", extra), 2)).toContain(why);
	});

	it.each(["pnpm-lock.yaml", "apps/api/package.json"])("fails when %s is added", async (path) => {
		expect(await reason(changed(path, { status: "A" }), 2)).toContain("added or removed");
	});

	it("fails for a new field in a package.json", async () => {
		const sources = world();
		const show = sources.show;
		sources.show = (ref, path) =>
			ref === "refs/tags/v1.2.4" && path === "apps/api/package.json"
				? show(ref, path).replace("}}", '},"scripts":{"postinstall":"x"}}')
				: show(ref, path);
		expect(await failed(sources)).toEqual(["2"]);
		expect(await reason(sources, 2)).toBe("apps/api/package.json changes scripts");
	});

	it("fails for a changed lockfile setting", async () => {
		const sources = world({ lockExtra: "patchedDependencies:\n  lib: abc\n" });
		expect(await failed(sources)).toEqual(["2"]);
		expect(await reason(sources, 2)).toBe("pnpm-lock.yaml changes patchedDependencies");
	});

	it("fails when nothing changed", async () => {
		expect(await failed(world({}, { changes: () => [] }))).toEqual(["2"]);
	});

	it.each<[string, Partial<Sources>, string[]]>([
		["the diff", { changes: fail }, ["2"]],
		[
			"a package.json",
			{ show: (ref, path) => (path.endsWith(".json") ? "{" : world().show(ref, path)) },
			["2", "4"],
		],
	])("fails when %s can't be read", async (_name, overrides, rules) => {
		expect(await failed(world({}, overrides))).toEqual(rules);
	});
});

describe("manifestChanges", () => {
	const changes = (before: object, after: object) =>
		manifestChanges(JSON.stringify(before), JSON.stringify(after));

	it("allows version numbers, overrides, engines and the own version", () => {
		const before = {
			version: "1.0.0",
			engines: { node: ">=22" },
			dependencies: { a: "^1.0.0", b: "npm:@x/c@~2.0.0", d: "workspace:*" },
			devDependencies: { e: ">=1 <2 || 3.x" },
		};
		const after = {
			version: "1.0.1",
			engines: { node: ">=24", pnpm: ">=10" },
			dependencies: { a: "1.0.2", b: "npm:@x/c@^2.1.0", d: "workspace:*" },
			devDependencies: { e: "^1.2.3-beta.1" },
			pnpm: { overrides: { "x>y": "^4.1.0" } },
		};
		expect(changes(before, after)).toEqual([]);
	});

	it.each([
		["^1.0.0", "git+https://example.com/a.git"],
		["^1.0.0", "https://example.com/a.tgz"],
		["^1.0.0", "file:../a"],
		["^1.0.0", "link:../a"],
		["^1.0.0", "user/repo"],
		["^1.0.0", "latest"],
		["^1.0.0", "npm:other@1.0.0"],
		["npm:a@1.0.0", "npm:other@1.0.0"],
		["workspace:*", "1.0.0"],
	])("refuses a dependency moving from %s to %s", (from, to) => {
		expect(changes({ dependencies: { a: from } }, { dependencies: { a: to } })).toEqual([
			"dependencies",
		]);
	});

	it.each(["npm:other@1.0.0", "-", "file:../a", "$a"])("refuses the override %s", (spec) => {
		expect(changes({}, { pnpm: { overrides: { a: spec } } })).toContain('pnpm.overrides["a"]');
	});

	it.each<[string, object, object]>([
		[
			"dependencies",
			{ dependencies: { a: "1.0.0" } },
			{ dependencies: { a: "1.0.0", b: "1.0.0" } },
		],
		["dependencies", { dependencies: { a: "1.0.0" } }, {}],
		["pnpm", {}, { pnpm: { patchedDependencies: { a: "a.patch" } } }],
		["pnpm", {}, { pnpm: { onlyBuiltDependencies: ["a"] } }],
		["packageManager", { packageManager: "pnpm@10.0.0" }, { packageManager: "pnpm@10.0.1" }],
		["exports", { exports: { a: "./a", b: "./b" } }, { exports: { b: "./b", a: "./a" } }],
	])("reports a change to %s", (field, before, after) => {
		expect(changes(before, after)).toEqual([field]);
	});
});

describe("rule 3", () => {
	const advisory = (id: string): Advisory => ({ id, module: "lib", severity: "critical" });

	it.each<[string, Sources["audit"], string]>([
		["nothing is fixed", () => [], "no high or critical advisory fixed"],
		["the advisory stays", () => [advisory("GHSA-a")], "no high or critical advisory fixed"],
		[
			"a new one comes in",
			(ref) => [advisory(ref.endsWith("v1.2.3") ? "GHSA-a" : "GHSA-b")],
			"new since v1.2.3: GHSA-b",
		],
		["the audit can't be read", fail, "unreadable"],
	])("fails alone when %s", async (_name, audit, why) => {
		const sources = world({}, { audit });
		expect(await failed(sources)).toEqual(["3"]);
		expect(await reason(sources, 3)).toContain(why);
	});
});

describe("rule 4", () => {
	const fails = async (sources: Sources, why: string) => {
		expect(await failed(sources)).toEqual(["4"]);
		expect(await reason(sources, 4)).toContain(why);
	};
	const script = { postinstall: "node x.js" };

	it.each<[string, Release, string]>([
		["a major change", { to: "2.0.0" }, "major change from 1.0.0"],
		["a 0.x minor change", { from: "0.3.0", to: "0.4.0" }, "major change from 0.3.0"],
		["a version under 3 days old", { published: { "1.0.1": { age: 2.9 } } }, "published 2.9 days"],
		["a new install script", { published: { "1.0.1": { scripts: script } } }, "install script"],
		[
			"a new preinstall script",
			{ published: { "1.0.1": { scripts: { preinstall: "x" } } } },
			"install script",
		],
		[
			"a new install script of the install kind",
			{ published: { "1.0.1": { scripts: { install: "x" } } } },
			"install script",
		],
		[
			"a new binding.gyp",
			{ published: { "1.0.1": { files: { "binding.gyp": "{}" } } } },
			"install script",
		],
		[
			"a tarball source",
			{ lockEntry: "{tarball: https://example.com/a.tgz}" },
			"not from the npm registry",
		],
		["a git source", { lockEntry: "{type: git, repo: x, commit: y}" }, "not from the npm registry"],
		[
			"a registry entry with its own tarball",
			{ lockEntry: "{integrity: sha512-a, tarball: https://example.com/a.tgz}" },
			"not from the npm registry",
		],
		["no sha512 hash", { lockEntry: "{integrity: sha1-abc}" }, "no sha512 integrity"],
		["a hash the registry lacks", { lockEntry: "{integrity: sha512-abc}" }, "differs"],
	])("fails alone for %s", async (_name, release, why) => {
		await fails(world(release), why);
	});

	it.each<[string, Release]>([
		["exactly 3 days old", { published: { "1.0.1": { age: 3 } } }],
		["a 0.x patch", { from: "0.3.0", to: "0.3.1" }],
		[
			"an install script the last release already had",
			{ published: { "1.0.0": { scripts: script }, "1.0.1": { scripts: script } } },
		],
	])("passes %s", async (_name, release) => {
		expect(await failed(world(release))).toEqual([]);
	});

	const lockWith = (extra: (lock: string) => string): Sources => {
		const sources = world();
		const show = sources.show;
		sources.show = (ref, path) =>
			ref === "refs/tags/v1.2.4" && path === "pnpm-lock.yaml"
				? extra(show(ref, path))
				: show(ref, path);
		return sources;
	};

	it("fails for a package that was not there before", async () => {
		const sources = lockWith((l) =>
			l
				.replace("snapshots:", "  new@1.0.0:\n    resolution: {integrity: sha512-a}\n\nsnapshots:")
				.concat("\n  new@1.0.0: {}\n")
		);
		await fails(sources, "new@1.0.0: package was not in the last release");
	});

	it.each(["lib@https://example.com/a.tgz", "lib@file:vendor/lib"])(
		"fails for the key %s",
		async (key) => {
			const sources = lockWith((l) => l.replace("lib@1.0.1:", `${key}:`));
			await fails(sources, `${key}: not from the npm registry`);
		}
	);

	it.each<[string, object]>([
		["a tarball outside the registry", { tarball: "https://example.com/a.tgz" }],
		["no tarball address", { tarball: undefined }],
		["no integrity", { integrity: undefined }],
	])("fails for a registry record with %s", async (_name, change) => {
		const good = world();
		const packument = async (name: string) => {
			const record = await good.packument(name);
			const version = record.versions?.["1.0.1"];
			Object.assign(version?.dist ?? {}, change);
			return record;
		};
		await fails(world({}, { packument }), "not in the npm registry");
	});

	it.each(["link:../../vendor/lib", "file:vendor/lib"])("fails for a new %s", async (link) => {
		const sources = lockWith((l) => l.replace("version: 1.0.1", `version: ${link}`));
		await fails(sources, `now points at ${link}`);
	});

	it("fails when a version that was there gets another source", async () => {
		const sources = world({
			to: "1.0.0",
			lockEntry: "{tarball: https://example.com/a.tgz}",
		});
		expect(await reason(sources, 4)).toContain("lib@1.0.0: not from the npm registry");
	});

	it.each<[string, Partial<Sources>, string]>([
		["the registry record", { packument: async () => fail() }, "unreadable"],
		["an empty registry record", { packument: async () => ({}) }, "not in the npm registry"],
		["the tarball", { tarball: async () => fail() }, "unreadable"],
		["another tarball", { tarball: async () => tarball({ a: "b" }) }, "does not match"],
		[
			"the lockfile",
			{
				show: (ref, path) => (path.endsWith(".yaml") ? "a: *b" : world().show(ref, path)),
				// Rule 2 reads the lockfile too.
				changes: () => [{ path: "README.md", status: "M", oldMode: "100644", newMode: "100644" }],
			},
			"unsupported YAML",
		],
	])("fails alone when %s can't be read", async (_name, overrides, why) => {
		await fails(world({}, overrides), why);
	});

	it("fails without a publication date", async () => {
		const good = world();
		const packument = async (name: string) => ({ ...(await good.packument(name)), time: {} });
		await fails(world({}, { packument }), "no publication date");
	});
});

describe("tarFiles", () => {
	it("throws on a tarball it can't read", () => {
		expect(() => tarFiles(Buffer.from("not gzip"))).toThrow();
		expect(() => tarFiles(gzipSync(Buffer.alloc(600, 1)))).toThrow("unreadable tarball");
		const pax = Buffer.alloc(1024);
		pax.write("pax", 0);
		pax.write((11).toString(8).padStart(11, "0"), 124);
		pax.write("x", 156);
		pax.write("11 size=1\n\n", 512);
		expect(() => tarFiles(gzipSync(pax))).toThrow("unreadable tarball");
	});
});

describe("readLockfile", () => {
	const base = "importers:\n  a:\n    b: c\npackages:\n  d@1.0.0:\n";

	it("reads the forms pnpm writes", () => {
		const lock = readLockfile(
			`${base}    engines: {node: '>= 0.8', npm: '1'}\n    cpu: [x64, arm]\n    peers:\n      - 'it''s'\n    none: {}\n`
		);
		expect(JSON.parse(JSON.stringify(lock.packages))).toEqual({
			"d@1.0.0": {
				engines: { node: ">= 0.8", npm: "1" },
				cpu: ["x64", "arm"],
				peers: ["it's"],
				none: {},
			},
		});
	});

	it.each([
		["an anchor", `${base}    a: &x 1\n`],
		["an alias", `${base}    a: *x\n`],
		["a block scalar", `${base}    a: >-\n      text\n`],
		["a merge key", `${base}    <<: {a: b}\n`],
		["a duplicate key", `${base}    a: 1\n    a: 2\n`],
		["a second document", `${base}---\nimporters:\n`],
		["a nested flow map", `${base}    a: {b: {c: d}}\n`],
		["a comment after a value", `${base}    a: b # c\n`],
		["an uneven indent", `${base}    a: 1\n      b: 2\n`],
		["no packages", "importers:\n  a:\n    b: c\n"],
		["nothing", ""],
	])("throws on %s", (_name, text) => {
		expect(() => readLockfile(text)).toThrow();
	});
});

describe("the lockfile graph", () => {
	const KIND = "https://example.com/kind.tgz";
	const tampered = (change: (lock: string) => string): Sources => {
		const sources = world();
		const show = sources.show;
		sources.show = (ref, path) => {
			const text = show(ref, path);
			if (ref !== "refs/tags/v1.2.4" || path !== "pnpm-lock.yaml") return text;
			const changed = change(text);
			expect(changed).not.toBe(text);
			return changed;
		};
		return sources;
	};
	const fails = async (sources: Sources, why: string) => {
		const result = await decide(sources);
		expect(result.rules[3]).toMatchObject({ pass: false });
		expect(result.rules[3].reason).toContain(why);
		expect(result.auto).toBe(false);
	};

	it("refuses a snapshot with no packages entry, which pnpm installs from", async () => {
		await fails(
			tampered(
				(l) =>
					`${l.replace("dep: 1.0.0", "dep: kind@6.0.3")}\n  kind@6.0.3:\n    resolution: {tarball: ${KIND}}\n`
			),
			"kind@6.0.3 is in snapshots and not in packages"
		);
	});

	it("refuses a packages entry with no snapshot", async () => {
		await fails(
			tampered((l) => l.replace("  other@1.0.0: {}\n", "")),
			"other@1.0.0 is in packages"
		);
	});

	it.each(["resolution", "id"])("refuses %s inside a snapshot", async (key) => {
		await fails(
			tampered((l) => l.replace("dep@1.0.0: {}", `dep@1.0.0:\n    ${key}: x`)),
			`dep@1.0.0 has ${key}`
		);
	});

	it("refuses dependencies on a packages entry, which pnpm merges over the snapshot", async () => {
		await fails(
			tampered((l) =>
				l.replace("  dep@1.0.0:\n", "  dep@1.0.0:\n    dependencies: {other: 1.0.0}\n")
			),
			"dep@1.0.0 has dependencies"
		);
	});

	it.each([
		["an importer", "version: 1.0.0", "version: 9.9.9"],
		["a snapshot", "dep: 1.0.0", "dep: 9.9.9"],
	])("refuses a reference from %s to nothing", async (_name, was, now) => {
		await fails(
			tampered((l) => l.replace(was, now)),
			"9.9.9, which is not in the lockfile"
		);
	});

	it.each([
		["an importer", "version: 1.0.0", "version: dep@1.0.0"],
		["a snapshot", "dep: 1.0.0", "dep: other@1.0.0"],
	])("refuses %s rewired to another package", async (_name, was, now) => {
		await fails(
			tampered((l) => l.replace(was, now)),
			"another package than the last release"
		);
	});

	it("refuses an importer version that doesn't satisfy its specifier", async () => {
		await fails(
			tampered((l) => l.replace("specifier: 1.0.0", "specifier: ^2.0.0")),
			"apps/api other"
		);
		const sources = tampered((l) => l.replace("specifier: 1.0.0", "specifier: ^2.0.0"));
		const show = sources.show;
		sources.show = (ref, path) => show(ref, path).replace('"other":"1.0.0"', '"other":"^2.0.0"');
		await fails(sources, "1.0.0 does not satisfy ^2.0.0");
	});

	it("refuses an importer specifier that isn't the one in package.json", async () => {
		await fails(
			tampered((l) => l.replace("specifier: 1.0.0", "specifier: '>=1'")),
			"package.json asks for 1.0.0"
		);
	});

	it("takes the specifier from a matching override", async () => {
		const sources = tampered((l) => l.replace("specifier: 1.0.0", "specifier: '>=1'"));
		const show = sources.show;
		sources.show = (ref, path) =>
			path === "package.json" ? '{"pnpm":{"overrides":{"other":">=1"}}}' : show(ref, path);
		expect((await decide(sources)).rules[3].pass).toBe(true);
	});

	it.each<[string, (lock: string) => string, string]>([
		[
			"a dependency the manifest doesn't declare",
			(l) => l.replace("      dep: 1.0.0", "      dep: 1.0.0\n      other: 1.0.0"),
			"does not declare other",
		],
		[
			"a declared dependency that was removed",
			(l) => l.replace("\n    dependencies:\n      dep: 1.0.0", " {}"),
			"lacks dep",
		],
	])("refuses a changed snapshot with %s", async (_name, change, why) => {
		await fails(tampered(change), why);
	});

	it("refuses a snapshot target outside the range the manifest declares", async () => {
		const good = world();
		const packument = async (name: string) => {
			const record = await good.packument(name);
			for (const version of Object.values(record.versions ?? {})) {
				if (name === "lib") version.dependencies = { dep: "^2.0.0" };
			}
			return record;
		};
		await fails(world({}, { packument }), "1.0.0 does not satisfy ^2.0.0");
	});

	it("lets a peer be outside its range, and a bundled dependency be absent", async () => {
		const good = world();
		const withLib = (change: (version: Record<string, unknown>) => void) =>
			world(
				{},
				{
					packument: async (name) => {
						const record = await good.packument(name);
						for (const version of Object.values(record.versions ?? {})) {
							if (name === "lib") change(version);
						}
						return record;
					},
				}
			);
		const peer = withLib((v) => {
			v.dependencies = {};
			v.peerDependencies = { dep: "^9.0.0" };
		});
		expect((await decide(peer)).rules[3].pass).toBe(true);
		const bundled = withLib((v) => {
			v.dependencies = { dep: "^1.0.0", inside: "1.0.0" };
			v.bundleDependencies = ["inside"];
		});
		expect((await decide(bundled)).rules[3].pass).toBe(true);
	});

	it("refuses a downgrade", async () => {
		await fails(world({ from: "1.0.1", to: "1.0.0" }), "not higher than 1.0.1");
	});

	it.each<[string, (lock: string) => string]>([
		["a lone CR", (l) => l.replace("engines: {node: '>=18'}", "libc:\n      - x\r  e@1.0.0:")],
		["a no-break space", (l) => l.replace("  dep@1.0.0:", "  dep@1.0.0\u00a0:")],
		["a tab", (l) => l.replace("    engines", "\tengines")],
		["a comment line", (l) => l.replace("    engines", "  # x:\n    engines")],
		["an unbalanced quote", (l) => l.replace("{node: '>=18'}", "{node: x'}")],
	])("refuses a lockfile with %s", async (_name, change) => {
		await fails(tampered(change), "unsupported");
	});
});

describe("satisfies", () => {
	it.each([
		["1.2.3", "1.2.3"],
		["1.2.3", "=v1.2.3"],
		["1.9.0", "^1.2.3"],
		["0.2.9", "^0.2.3"],
		["0.0.3", "^0.0.3"],
		["0.9.0", "^0"],
		["1.2.9", "~1.2.3"],
		["1.9.9", "~1"],
		["3.0.0", ">=2 <4"],
		["3.0.0", ">= 2.1.2 < 4"],
		["2.0.0", "^1.0.0 || ^2.0.0"],
		["1.5.0", "1.2.3 - 2"],
		["1.5.0", "1.x"],
		["9.0.0", "*"],
		["9.0.0", ""],
		["1.3.0", ">1.2"],
		["1.2.9", "<=1.2"],
		["7.0.0", "^7.0.0-0"],
		["1.0.0-beta.1", "1.0.0-beta.1"],
		["1.0.0-beta.2", "^1.0.0-beta.2"],
	])("%s satisfies %j", (version, range) => {
		expect(satisfies(version, range)).toBe(true);
	});

	it.each([
		["1.2.4", "1.2.3"],
		["2.0.0", "^1.2.3"],
		["1.2.2", "^1.2.3"],
		["0.3.0", "^0.2.3"],
		["0.0.4", "^0.0.3"],
		["1.3.0", "~1.2.3"],
		["4.0.0", ">=2 <4"],
		["2.0.0", "<2.0.0-0"],
		["1.2.9", ">1.2"],
		["1.3.0", "<=1.2"],
		["2.0.0-rc.1", "^1.0.0"],
		["1.0.0", "latest"],
		["1.0.0", "workspace:*"],
		["1.0.0", "https://example.com/a.tgz"],
		["1.0.0", "1.0.0 || latest"],
	])("%s does not satisfy %j", (version, range) => {
		expect(satisfies(version, range)).toBe(false);
	});
});

describe("release.yml", () => {
	const yml = releaseYml.replaceAll("\r\n", "\n");
	const job = (name: string) =>
		new RegExp(`^  ${name}:\\n(?:(?:    .*)?\\n)*`, "m").exec(`${yml}\n`)?.[0] ?? "";

	it("restores no cache in the jobs that build or decide", () => {
		expect(job("release")).toContain("pnpm install");
		expect(job("release")).not.toMatch(/^\s*(cache:|- uses: actions\/cache)/m);
		expect(job("approval")).not.toMatch(/cache:/);
	});

	it("gives the CI gate a read-only token", () => {
		expect(job("ci")).toContain("permissions:\n      contents: read");
	});

	it("runs the decision scripts of the last release", () => {
		expect(job("approval")).toContain('git archive "$released" scripts');
		expect(job("approval")).toMatch(/grep -qx success; then released=\$commit/);
		expect(job("approval")).toContain('node "$RUNNER_TEMP/rules/scripts/release-approval.ts"');
		expect(job("approval")).not.toContain("node scripts/");
	});
});
