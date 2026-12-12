import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Comfortable spacing scale (Dec 2026): the platform felt cramped at the old
// 0.5rem base unit, so the default ("comfortable") density grew one step. The
// compact density variant is the deliberate dense opt-in and must stay tighter
// than the default, so a change that flips that relationship fails here.
const tokensCss = readFileSync(join(__dirname, "tokens.css"), "utf-8");

function rootValue(prop: string): string | undefined {
	const root = /:root\s*\{([\s\S]*?)\n\}/.exec(tokensCss)?.[1] ?? "";
	return new RegExp(`--${prop}:\\s*([^;]+);`).exec(root)?.[1]?.trim();
}

function compactValue(prop: string): string | undefined {
	const block = /\[data-density="compact"\]\s*\{([\s\S]*?)\n\t\}/.exec(tokensCss)?.[1] ?? "";
	return new RegExp(`--${prop}:\\s*([^;]+);`).exec(block)?.[1]?.trim();
}

describe("tokens.css — comfortable spacing scale", () => {
	it("sets the comfortable base unit, row padding, control height and topbar height", () => {
		expect(rootValue("space-unit")).toBe("0.625rem");
		expect(rootValue("row-py")).toBe("0.625rem");
		expect(rootValue("control-height")).toBe("2.5rem");
		expect(rootValue("topbar-height")).toBe("60px");
	});

	it("keeps the compact density variant tighter than the comfortable default", () => {
		const rem = (v: string) => Number.parseFloat(v);
		expect(rem(compactValue("space-unit") ?? "0")).toBeLessThan(
			rem(rootValue("space-unit") ?? "0")
		);
		expect(rem(compactValue("row-py") ?? "0")).toBeLessThan(rem(rootValue("row-py") ?? "0"));
		expect(rem(compactValue("control-height") ?? "0")).toBeLessThan(
			rem(rootValue("control-height") ?? "0")
		);
	});
});
