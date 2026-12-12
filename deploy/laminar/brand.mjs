// Puts the Laminar name and L mark into the built web app (apps/web/dist) before deploy, so
// the first paint already says Laminar. The upstream sources keep "Projektor": the running app
// gets the name from BRAND_NAME / BRAND_MARK (wrangler.jsonc), and this only fixes what is baked
// into the HTML and bundles before that runs. "Projektor Mono" is a font name and stays.
import { copyFileSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "../../apps/web/dist");
const NAME = "Laminar";
const MARK = "L";

let files = 0;
function walk(dir) {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) walk(path);
		else if (/\.(html|js|json|webmanifest)$/.test(name)) rewrite(path);
	}
}
function rewrite(path) {
	const before = readFileSync(path, "utf8");
	const after = before
		.replace(/\bProjektor\b(?! Mono)/g, NAME)
		.replace(/<span class="brand-mark">P<\/span>/g, `<span class="brand-mark">${MARK}</span>`);
	if (after !== before) {
		writeFileSync(path, after);
		files++;
	}
}

walk(dist);
for (const icon of ["favicon.svg", "icon-192.png", "icon-512.png"]) {
	copyFileSync(join(here, "brand", icon), join(dist, icon));
}
const left = execLeft();
console.log(`brand: ${files} files now say ${NAME}; icons replaced; ${left} "Projektor" left (font name)`);

function execLeft() {
	let n = 0;
	const count = (dir) => {
		for (const name of readdirSync(dir)) {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) count(path);
			else if (/\.(html|js|json)$/.test(name)) n += (readFileSync(path, "utf8").match(/\bProjektor\b/g) ?? []).length;
		}
	};
	count(dist);
	return n;
}
