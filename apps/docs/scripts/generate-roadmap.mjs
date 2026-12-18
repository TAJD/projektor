/**
 * Renders scripts/roadmap-image.html to docs/images/roadmap.png (3600px wide), the
 * picture on the roadmap page.
 *
 * Static output: rerun with `node apps/docs/scripts/generate-roadmap.mjs` after editing
 * the HTML, and make the same edit to the text in src/content/docs/roadmap.md. Uses the
 * web app's Playwright, and needs network access for the IBM Plex Sans web font.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const outPath = join(root, "docs", "images", "roadmap.png");
const { chromium } = createRequire(join(root, "apps", "web", "package.json"))("@playwright/test");

const browser = await chromium.launch();
try {
	const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 3 });
	await page.goto(pathToFileURL(join(here, "roadmap-image.html")).href, { waitUntil: "networkidle" });
	const fontLoaded = await page.evaluate(() =>
		document.fonts.ready.then((fonts) => [...fonts].some((font) => font.status === "loaded"))
	);
	if (!fontLoaded) throw new Error("IBM Plex Sans did not load, so the image would use a fallback font.");
	const png = await page.screenshot({ fullPage: true });
	await sharp(png).png({ palette: true, quality: 100, effort: 10 }).toFile(outPath);
	console.log(`Wrote roadmap image to ${outPath}`);
} finally {
	await browser.close();
}
