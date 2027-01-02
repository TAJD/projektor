// PROJ-1361: one import can make most of the API depend on a file it has nothing to do
// with. Before PROJ-1360, `services/types.ts` reached into `file-claims.ts` for a default
// value, which alone was a fifth of the API's average reach.
//
// Reach is how many API source files import a file, directly or through others: the files a
// change to it can affect. Type-only imports count, because a changed type affects its users.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	averageReach,
	buildModuleGraph,
	costliestImports,
	downstreamReach,
	importLoops,
	readModuleGraph,
} from "./module-graph";

// 28.4 when recorded. Ordinary features moved it by about 0.3 over several releases, and the
// imports worth catching by 4 or more. Raise it in the PR that needs to, and say why there.
const MAX_AVERAGE_REACH = 30;

// Remove an entry once its loop is gone.
const KNOWN_LOOPS = [["services/activity.ts", "services/credential-limits.ts"]];

const GUIDE = "See apps/docs/src/content/docs/contributing/code-structure.md.";

const graphOf = (files: Record<string, string>) => buildModuleGraph(new Map(Object.entries(files)));

describe("module graph", () => {
	it("counts direct and indirect importers once each", () => {
		const graph = graphOf({
			"lib/base.ts": "",
			"a.ts": 'import { x } from "./lib/base";',
			"b.ts": 'import type { X } from "./a"; export * from "./lib/base";',
			"c.ts": 'const a = await import("./b"); import "hono";',
		});
		expect(Object.fromEntries(downstreamReach(graph))).toEqual({
			"lib/base.ts": 3,
			"a.ts": 2,
			"b.ts": 1,
			"c.ts": 0,
		});
		expect(averageReach(graph)).toBe(1.5);
	});

	it("names the import that adds the most reach", () => {
		const graph = graphOf({
			"big.ts": 'import "./deep";',
			"deep.ts": "",
			"types.ts": 'import { n } from "./big";',
			"a.ts": 'import "./types";',
			"b.ts": 'import "./types";',
		});
		expect(costliestImports(graph, 1)).toEqual([
			{ from: "types.ts", to: "big.ts", reach: expect.closeTo(1.2) },
		]);
	});

	it("finds loops of any length, but not through type-only imports", () => {
		const graph = graphOf({
			"a.ts": 'import "./b";',
			"b.ts": 'import "./c";',
			"c.ts": 'import { a } from "./a";',
			"d.ts": 'import { e } from "./e";',
			"e.ts": 'import { type D } from "./d"; import type { D2 } from "./d";',
		});
		expect(importLoops(graph)).toEqual([["a.ts", "b.ts", "c.ts"]]);
	});
});

describe("API source", () => {
	const graph = readModuleGraph(join(import.meta.dirname, "..", ".."));

	it("keeps the average reach under the recorded limit", () => {
		const average = averageReach(graph);
		const worst =
			average > MAX_AVERAGE_REACH
				? costliestImports(graph).map((c) => `  ${c.from} -> ${c.to} (adds ${c.reach.toFixed(1)})`)
				: [];
		expect(
			average,
			`A change to an API file can now affect ${average.toFixed(1)} others on average. ` +
				`Look for an import your change added among those that add the most:\n${worst.join("\n")}\n${GUIDE}\n`
		).toBeLessThanOrEqual(MAX_AVERAGE_REACH);
	});

	it("has no new import loops", () => {
		expect(
			importLoops(graph),
			`Files that import each other can't be understood or tested apart. Move what they share into a third file. ${GUIDE}`
		).toEqual(KNOWN_LOOPS);
	});
});
