/** Quick switcher button and search box. Keys start with `quickSwitcher.`. */
export const quickSwitcher = {
	"quickSwitcher.dialog": "Search pages and issues",
	"quickSwitcher.failed": "Couldn't search.",
	"quickSwitcher.failedIssues": "Couldn't search issues.",
	"quickSwitcher.failedPages": "Couldn't search pages.",
	"quickSwitcher.hint": "Type part of a page or issue title, or an issue ref such as PROJ-42.",
	"quickSwitcher.issues": "Issues",
	"quickSwitcher.label": "Search",
	"quickSwitcher.loadFailed": "Couldn't open. Reload the page.",
	"quickSwitcher.none": "Nothing found.",
	"quickSwitcher.offline": "You're offline. Search needs a connection.",
	"quickSwitcher.pages": "Pages",
	"quickSwitcher.placeholder": "Title or PROJ-42",
	"quickSwitcher.results": "{count, plural, one {# result} other {# results}}",
	"quickSwitcher.searching": "Searching…",
	"quickSwitcher.shortcutTitle": "Search ({shortcut})",
} as const;

export type QuickSwitcherKey = keyof typeof quickSwitcher;
