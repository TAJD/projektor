import { resolveWorkspaceSlug } from "./workspace";

export interface BrandConfig {
	name: string;
	mark: string;
	accent: string | null;
	onAccent: string | null;
	logoUrl: string | null;
	features?: FeatureConfig;
}

export interface FeatureConfig {
	realtime: { enabled: boolean };
}

export interface WorkspaceBrandDto {
	displayName: string | null;
	accent: string | null;
	onAccent: string | null;
	fontFamily: string | null;
	fontUrl: string | null;
	logoUrl: string | null;
}

const DEFAULT_NAME = "Projektor";
const DEFAULT_MARK = "P";
const DEFAULT_FEATURE_CONFIG: FeatureConfig = {
	realtime: { enabled: false },
};

function firstChar(value: string): string {
	return [...value][0] ?? "";
}

function deriveMark(name: string): string {
	const trimmed = name.trim();
	return trimmed ? firstChar(trimmed).toUpperCase() : DEFAULT_MARK;
}

function layerWorkspaceBrand(base: BrandConfig, ws: WorkspaceBrandDto): BrandConfig {
	return {
		name: ws.displayName ?? base.name,
		mark: ws.displayName ? deriveMark(ws.displayName) : base.mark,
		accent: ws.accent ?? base.accent,
		onAccent: ws.onAccent ?? base.onAccent,
		logoUrl: ws.logoUrl ?? base.logoUrl,
		features: base.features,
	};
}

let cached: BrandConfig | null = null;
let applied: BrandConfig | null = null;
let inFlight: Promise<BrandConfig | null> | null = null;

export const BRAND_APPLIED_EVENT = "projektor:brand-applied";

function normalizeFeatureConfig(value: unknown): FeatureConfig {
	const source =
		typeof value === "object" && value !== null ? (value as { realtime?: unknown }) : null;
	const realtimeSource =
		typeof source?.realtime === "object" && source.realtime !== null
			? (source.realtime as { enabled?: unknown })
			: null;
	return {
		realtime: { enabled: realtimeSource?.enabled === true },
	};
}

export function getBrandName(): string {
	const current = applied ?? cached;
	return current && typeof current.name === "string" ? current.name : DEFAULT_NAME;
}

/** Test helper: forget both the fetch cache and the currently applied brand. */
export function resetBrandForTests(): void {
	cached = null;
	applied = null;
	inFlight = null;
}

export function applyBrandToDocument(brand: BrandConfig): void {
	const name = typeof brand.name === "string" && brand.name ? brand.name : DEFAULT_NAME;
	const mark = typeof brand.mark === "string" && brand.mark ? brand.mark : DEFAULT_MARK;
	applied = { ...brand, name, mark };

	if (name !== DEFAULT_NAME) {
		const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
		if (appleTitle) appleTitle.setAttribute("content", name);
		const brandNameEl = document.querySelector(".topbar-brand .brand-name");
		if (brandNameEl) brandNameEl.textContent = name;
	}

	if (mark !== DEFAULT_MARK) {
		const markEl = document.querySelector(".topbar-brand .brand-mark");
		if (markEl) markEl.textContent = mark;
	}

	if (brand.logoUrl) {
		for (const selector of ['link[rel="icon"]', 'link[rel="apple-touch-icon"]']) {
			const el = document.querySelector(selector);
			if (el) {
				el.setAttribute("href", brand.logoUrl);
				el.removeAttribute("type");
			}
		}
	}

	if (brand.accent) {
		document.documentElement.style.setProperty("--light-accent", brand.accent);
		document.documentElement.style.setProperty("--dark-accent", brand.accent);
		for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
			meta.setAttribute("content", brand.accent);
		}
	}
	if (brand.onAccent) {
		document.documentElement.style.setProperty("--light-on-accent", brand.onAccent);
		document.documentElement.style.setProperty("--dark-on-accent", brand.onAccent);
	}

	// Title and description tags are rendered by i18n/page-title from the active
	// locale, the current brand and the page's own metadata. Tell it the brand
	// changed instead of rewriting free-form text here: replacing "Projektor"
	// would also corrupt user-entered issue titles and descriptions.
	document.dispatchEvent(new CustomEvent(BRAND_APPLIED_EVENT));
}

export function applyCachedBrand(): void {
	if (cached) applyBrandToDocument(cached);
}

/**
 * For standalone unauthenticated pages (the public share view) that already have a
 * workspace brand in hand — from the share API response, resolved server-side from the
 * token — rather than a workspace slug to fetch separately. Still layers over the
 * deploy-level brand so a self-hoster's defaults hold when the workspace has none set.
 */
export async function applyShareBrand(
	wsBrand: WorkspaceBrandDto,
	fetchImpl: typeof fetch = fetch
): Promise<void> {
	let brand: BrandConfig = {
		name: DEFAULT_NAME,
		mark: DEFAULT_MARK,
		accent: null,
		onAccent: null,
		logoUrl: null,
	};
	try {
		const res = await fetchImpl("/api/config/brand");
		if (res.ok) brand = (await res.json()) as BrandConfig;
	} catch {}

	applyBrandToDocument(layerWorkspaceBrand(brand, wsBrand));
}

async function loadBrand(fetchImpl: typeof fetch = fetch): Promise<BrandConfig | null> {
	if (cached) {
		return cached;
	}
	if (!inFlight) {
		inFlight = (async () => {
			try {
				let brand: BrandConfig;
				try {
					const res = await fetchImpl("/api/config/brand");
					if (!res.ok) return null;
					brand = (await res.json()) as BrandConfig;
				} catch {
					return null;
				}

				const workspaceSlug = resolveWorkspaceSlug();
				if (workspaceSlug) {
					try {
						const wsRes = await fetchImpl(`/api/workspaces/${workspaceSlug}/brand`, {
							credentials: "include",
							headers: { "X-Workspace-Slug": workspaceSlug },
						});
						if (wsRes.ok) {
							brand = layerWorkspaceBrand(brand, (await wsRes.json()) as WorkspaceBrandDto);
						}
					} catch {}
				}

				cached = brand;
				return brand;
			} finally {
				inFlight = null;
			}
		})();
	}
	return inFlight;
}

export async function applyBrand(fetchImpl: typeof fetch = fetch): Promise<void> {
	const brand = await loadBrand(fetchImpl);
	if (brand) applyBrandToDocument(brand);
}

/**
 * Runtime capability flags, read from the same cached brand response so consumers do
 * not introduce another page-load request. Missing or malformed fields fail closed.
 */
export async function getFeatureConfig(fetchImpl: typeof fetch = fetch): Promise<FeatureConfig> {
	const brand = await loadBrand(fetchImpl);
	return normalizeFeatureConfig(brand?.features ?? DEFAULT_FEATURE_CONFIG);
}
