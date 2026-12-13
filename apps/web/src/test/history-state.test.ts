import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return /\.(ts|tsx|astro)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
	});
}

describe("history.replaceState (PROJ-1137)", () => {
	it("never wipes the ClientRouter's state by passing null", () => {
		const offenders = sourceFiles(SRC)
			.filter((file) => /history\.replaceState\(\s*null\b/.test(readFileSync(file, "utf-8")))
			.map((file) => relative(SRC, file));
		expect(offenders).toEqual([]);
	});
});
