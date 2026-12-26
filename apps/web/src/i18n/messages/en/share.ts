export const share = {
	"share.assignedTo": "Assignee: {name}",
	"share.banner": "Shared view · Expires {date}",
	"share.created": "Created {date}",
	"share.documentTitle": "{title} — {brand}",
	"share.error.genericBody": "Unable to load the shared issue. Please try again later.",
	"share.error.genericTitle": "Something went wrong",
	"share.error.notFoundBody":
		"This share link may have expired (links are valid for 3 days) or the URL is incorrect.",
	"share.error.notFoundTitle": "Link not found or expired",
	"share.fields": "Fields",
	"share.goHome": "Go to Projektor",
	"share.invalidLink": "Invalid share link.",
	"share.meta.description": "Shared from {brand}.",
	"share.noDescription": "No description.",
	"share.pageTitle": "Shared — {brand}",
	"share.signInToCollaborate": "Sign in to collaborate",
	"share.updated": "Updated {date}",
	"share.wikiEmpty": "This page is empty.",
} as const;

export type ShareKey = keyof typeof share;
