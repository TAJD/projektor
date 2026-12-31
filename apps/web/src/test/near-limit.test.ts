import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nearLimitWarning } from "../../../../scripts/near-limit";

const file = join(process.cwd(), "src/test/a.test.ts");

describe("nearLimitWarning", () => {
	it("warns once a test has used over half its limit", () => {
		expect(
			nearLimitWarning({ name: "saves 100%\nof it", file, line: 7, ms: 2600, limitMs: 5000 })
		).toBe(
			"::warning file=apps/web/src/test/a.test.ts,line=7,title=Test near its time limit::" +
				'"saves 100%25%0Aof it" took 2.6 s of its 5.0 s limit. Make the test do less; don\'t raise the limit.'
		);
	});

	it("says nothing at half the limit, or when there is no limit", () => {
		expect(nearLimitWarning({ name: "a", file, ms: 2500, limitMs: 5000 })).toBeUndefined();
		expect(nearLimitWarning({ name: "a", file, ms: 9000, limitMs: 0 })).toBeUndefined();
	});
});
