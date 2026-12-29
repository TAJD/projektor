/**
 * Regenerates the playbook docs pages (each has no hand-edited prose, like
 * workflow-spec.md) from the single source of truth in
 * src/services/playbook-content.ts. index.md in the output directory is the one
 * exception — a hand-authored section landing page this script never touches.
 *
 * CI runs this and fails if the committed files are stale (see
 * .github/workflows/ci.yml), the same pattern as gen-workflow-spec.ts.
 *
 *   pnpm --filter @projektor/api gen:playbooks
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PLAYBOOKS } from "../src/services/playbook-content";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", ".."); // apps/api/scripts -> repo root
const outDir = join(repoRoot, "apps", "docs", "src", "content", "docs", "agents", "playbooks");

mkdirSync(outDir, { recursive: true });

// Clear stale generated entries (a renamed/removed playbook) before writing the
// current set, same reasoning as any generated-directory sync step — but never
// touch index.md, the hand-authored landing page for this section (PROJ-609).
const expectedFiles = new Set(PLAYBOOKS.map((p) => `${p.name}.md`));
for (const entry of readdirSync(outDir)) {
	if (entry === "index.md" || expectedFiles.has(entry)) continue;
	rmSync(join(outDir, entry), { recursive: true });
}

for (const playbook of PLAYBOOKS) {
	const frontmatter = [
		"---",
		`title: "${playbook.title}"`,
		`description: "${playbook.description}"`,
		'editUrl: "https://github.com/TAJD/projektor/edit/main/apps/api/src/services/playbook-content.ts"',
		"sidebar:",
		`  order: ${playbook.sidebarOrder}`,
		"---",
	].join("\n");

	const outPath = join(outDir, `${playbook.name}.md`);
	writeFileSync(outPath, `${frontmatter}\n${playbook.body}`, "utf8");
	console.log(`Updated ${outPath}`);
}
