// The import graph of a source folder, and how far a change to one file can reach through
// it. Used by module-reach.node.test.ts and scripts/code-structure.ts.

import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";

/** For each file, the files it imports: `all`, and `value` without type-only imports. */
export type ModuleGraph = Map<string, { all: Set<string>; value: Set<string> }>;

export type ImportCost = { from: string; to: string; reach: number };

const isSource = (f: string) => /\.tsx?$/.test(f) && !/\.d\.ts$|\.test\.tsx?$|^test\//.test(f);

function isTypeOnly(n: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
	if (ts.isExportDeclaration(n)) {
		const named = n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause : null;
		return n.isTypeOnly || (!!named?.elements.length && named.elements.every((e) => e.isTypeOnly));
	}
	const clause = n.importClause;
	if (!clause) return false;
	if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
	const named = clause.namedBindings;
	return (
		!clause.name &&
		!!named &&
		ts.isNamedImports(named) &&
		named.elements.length > 0 &&
		named.elements.every((e) => e.isTypeOnly)
	);
}

export function buildModuleGraph(sources: ReadonlyMap<string, string>): ModuleGraph {
	const graph: ModuleGraph = new Map();
	for (const [file, text] of sources) {
		const all = new Set<string>();
		const value = new Set<string>();
		const add = (specifier: string, typeOnly: boolean) => {
			if (!specifier.startsWith(".")) return;
			const base = posix.join(posix.dirname(file), specifier);
			const target = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) =>
				sources.has(f)
			);
			if (!target) return;
			all.add(target);
			if (!typeOnly) value.add(target);
		};
		const visit = (n: ts.Node) => {
			if (
				(ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) &&
				n.moduleSpecifier &&
				ts.isStringLiteral(n.moduleSpecifier)
			) {
				add(n.moduleSpecifier.text, isTypeOnly(n));
			} else if (
				ts.isCallExpression(n) &&
				n.expression.kind === ts.SyntaxKind.ImportKeyword &&
				ts.isStringLiteral(n.arguments[0])
			) {
				add(n.arguments[0].text, false);
			}
			ts.forEachChild(n, visit);
		};
		visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
		graph.set(file, { all, value });
	}
	return graph;
}

export function readModuleGraph(root: string): ModuleGraph {
	const files = readdirSync(root, { recursive: true, encoding: "utf8" })
		.map((f) => f.replaceAll("\\", "/"))
		.filter(isSource)
		.sort();
	return buildModuleGraph(new Map(files.map((f) => [f, readFileSync(join(root, f), "utf8")])));
}

/** For each file, how many others import it, directly or through other files. */
export function downstreamReach(graph: ModuleGraph): Map<string, number> {
	const importers = new Map<string, string[]>([...graph.keys()].map((f) => [f, []]));
	for (const [file, { all }] of graph) for (const t of all) importers.get(t)?.push(file);
	return new Map(
		[...graph.keys()].map((file) => {
			const seen = new Set([file]);
			for (const f of seen) for (const i of importers.get(f) ?? []) seen.add(i);
			return [file, seen.size - 1];
		})
	);
}

export function averageReach(graph: ModuleGraph): number {
	return [...downstreamReach(graph).values()].reduce((a, b) => a + b, 0) / graph.size;
}

/** The imports whose removal would lower the average reach most, with the average each adds. */
export function costliestImports(graph: ModuleGraph, limit = 10): ImportCost[] {
	const before = averageReach(graph);
	const costs: ImportCost[] = [];
	for (const [from, { all }] of graph) {
		for (const to of [...all]) {
			all.delete(to);
			costs.push({ from, to, reach: before - averageReach(graph) });
			all.add(to);
		}
	}
	return costs.sort((a, b) => b.reach - a.reach).slice(0, limit);
}

/** Groups of files that import each other in a loop, ignoring type-only imports. */
export function importLoops(graph: ModuleGraph): string[][] {
	const reachable = new Map(
		[...graph.keys()].map((file) => {
			const seen = new Set<string>(graph.get(file)?.value);
			for (const f of seen) for (const t of graph.get(f)?.value ?? []) seen.add(t);
			return [file, seen];
		})
	);
	const loops = new Map<string, string[]>();
	for (const [file, seen] of reachable) {
		if (!seen.has(file)) continue;
		const group = [...seen].filter((f) => reachable.get(f)?.has(file)).sort();
		loops.set(group.join(), group);
	}
	return [...loops.values()];
}
