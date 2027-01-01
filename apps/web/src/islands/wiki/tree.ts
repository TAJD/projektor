import type { FlatEntry, TreeNode } from "./types";

// PROJ-514: walks the tree already fetched by useWikiTree to discover distinct `type`
// values for the sidebar filter dropdown, instead of issuing a second unfiltered fetch.
export function collectTreeTypes(nodes: readonly TreeNode[]): string[] {
	const types: string[] = [];
	for (const node of nodes) {
		if (node.type) types.push(node.type);
		types.push(...collectTreeTypes(node.children));
	}
	return types;
}

export function flattenTree(
	nodes: readonly TreeNode[],
	parentId: string | null = null
): Record<string, FlatEntry> {
	const map: Record<string, FlatEntry> = {};
	for (const node of nodes) {
		map[node.id] = { id: node.id, slug: node.slug, title: node.title, parentId };
		const childMap = flattenTree(node.children, node.id);
		for (const [k, v] of Object.entries(childMap)) map[k] = v;
	}
	return map;
}

export function getBreadcrumbs(pageId: string, map: Record<string, FlatEntry>): FlatEntry[] {
	const crumbs: FlatEntry[] = [];
	let cur: FlatEntry | undefined = map[pageId];
	const seen = new Set<string>();
	while (cur && !seen.has(cur.id)) {
		seen.add(cur.id);
		crumbs.unshift(cur);
		cur = cur.parentId ? map[cur.parentId] : undefined;
	}
	return crumbs;
}
