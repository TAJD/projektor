import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const webPublic = join(here, "..", "..", "web", "public");
const docsPublic = join(here, "..", "public");

const ACCENT = process.env.BRAND_ACCENT ?? "#007a87";
const ON_ACCENT = process.env.BRAND_ON_ACCENT ?? "#ffffff";
// Unset: the drawn lens P. Set: that letter, typed, for a self-hosted brand.
const MARK = process.env.BRAND_MARK;
const FONT = process.env.BRAND_FONT ?? "'IBM Plex Sans', system-ui, sans-serif";

// Drawn on a 32-unit grid and centred on its own bounds, so no device's font can shift it.
// The same shapes are in the top bar's .brand-mark (apps/web/src/layouts/Base.astro).
const LENS_P = `<circle cx="16" cy="13.5" r="4.75" fill="none" stroke="${ON_ACCENT}" stroke-width="3.5"/>
  <path d="M11.25 13.5V25" stroke="${ON_ACCENT}" stroke-width="3.5"/>`;

function glyph() {
	if (!MARK) return LENS_P;
	return `<text x="16" y="22" font-family="${FONT}" font-size="18" font-weight="700" fill="${ON_ACCENT}" text-anchor="middle">${MARK}</text>`;
}

// `maskable` icons are cropped by the OS, so they fill the square; the glyph already sits
// inside the 80% safe zone.
function iconSvg(size, { maskable = false } = {}) {
	const rx = maskable ? 0 : 7;
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}">
  <rect width="32" height="32" rx="${rx}" fill="${ACCENT}"/>
  ${glyph()}
</svg>
`;
}

const svg32 = iconSvg(32);
writeFileSync(join(webPublic, "favicon.svg"), svg32);
writeFileSync(join(docsPublic, "favicon.svg"), svg32);

for (const size of [192, 512]) {
	for (const [suffix, maskable] of [
		["", false],
		["-maskable", true],
	]) {
		const png = await sharp(Buffer.from(iconSvg(size, { maskable }))).png().toBuffer();
		writeFileSync(join(webPublic, `icon${suffix}-${size}.png`), png);
	}
}

console.log(
	"Wrote favicon.svg (web + docs) and web/icon-{192,512}.png, web/icon-maskable-{192,512}.png"
);
