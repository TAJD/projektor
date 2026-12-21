// Safari only supports -webkit-user-select, and the CSS minifier drops the prefix when
// build.cssTarget has no Safari in it (PROJ-1194). Only the built CSS can show that.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist", import.meta.url));
let checked = 0;
const bad = [];
for (const file of readdirSync(dist, { recursive: true })) {
	if (!file.endsWith(".css")) continue;
	const css = readFileSync(join(dist, file), "utf8");
	for (const [rule, body] of css.matchAll(/[^{}]*\{([^{}]*)\}/g)) {
		if (!/(^|;)\s*user-select:/.test(body)) continue;
		checked++;
		if (!body.includes("-webkit-user-select:")) bad.push(`${file}: ${rule.trim()}`);
	}
}

if (checked === 0 || bad.length > 0) {
	console.error(
		checked === 0
			? "assert-css-prefixes: found no user-select rule in dist, so nothing was checked"
			: `assert-css-prefixes: user-select without -webkit-user-select (check build.cssTarget):\n${bad.join("\n")}`
	);
	process.exit(1);
}
console.log(`assert-css-prefixes: OK (checked ${checked} rule(s))`);
