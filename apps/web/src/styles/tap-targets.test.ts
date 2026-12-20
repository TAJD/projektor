import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Tap-target standard: 36px buttons/selects (32px small) on desktop, 44px on phones.
// WCAG 2.5.8's 24px floor is the legal minimum; these are the comfortable defaults
// (raised from 32px/28px in Dec 2026 as part of the comfortable-spacing pass).
const css = readFileSync(join(__dirname, "components.css"), "utf-8");
const rule = (selector: string) => {
	const m = new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(
		css
	);
	if (!m) throw new Error(`no rule for ${selector}`);
	return m[1];
};

describe("button and select sizing", () => {
	it("gives .btn and .select-button a 36px minimum, .btn-sm 32px", () => {
		expect(rule(".btn")).toMatch(/min-height:\s*2\.25rem/);
		expect(rule(".select-button")).toMatch(/min-height:\s*2\.25rem/);
		expect(rule(".btn-sm")).toMatch(/min-height:\s*2rem/);
	});

	it("gives text fields and native selects the same 36px, and 44px on phones", () => {
		expect(rule(".field")).toMatch(/min-height:\s*2\.25rem/);
		expect(rule(".field")).toMatch(/var\(--border-control\)/);
		expect(rule(".select-native")).toMatch(/min-height:\s*2\.25rem/);
		expect(css).toMatch(/\.field,\s*\.select-native \{\s*min-height:\s*2\.75rem;/);
	});

	it("raises both to 44px on phones", () => {
		expect(css).toMatch(
			/@media \(max-width: 640px\) \{\s*\.btn,\s*\.select-button \{\s*min-height:\s*2\.75rem;/
		);
	});

	it("outline buttons share the control border used by fields and selects", () => {
		expect(rule(".btn-outline")).toMatch(/border-color:\s*var\(--border-control\)/);
	});
});
