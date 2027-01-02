// PROJ-816: a new page's wiki_fts rowid. Random 52-bit (safe JS integer), offset past
// the small rowids migration 0065 backfilled from wiki_pages.rowid; the unique index on
// wiki_pages.search_rowid backs it.
export function newSearchRowid(): number {
	const [hi, lo] = crypto.getRandomValues(new Uint32Array(2));
	// 20 + 32 = 52 random bits; + 2^40 stays below Number.MAX_SAFE_INTEGER (2^53).
	return 2 ** 40 + ((hi & 0xfffff) * 2 ** 32 + lo);
}
