/** Quick capture button, dialog and toast messages. Keys start with `quickCapture.`. */
export const quickCapture = {
	"quickCapture.addDetails": "Add details",
	"quickCapture.field.project": "Project",
	"quickCapture.field.title": "Title",
	"quickCapture.label": "Quick capture",
	"quickCapture.loadFailed": "Couldn't open. Reload the page.",
	"quickCapture.offline": "Not saved: you're offline. Your title is kept.",
	"quickCapture.placeholder": "What's on your mind?",
	"quickCapture.saveFailed": "Not saved ({error}). Your title is kept.",
	"quickCapture.saved": "Saved",
	"quickCapture.shortcutTitle": "Quick capture ({shortcut})",
} as const;

export type QuickCaptureKey = keyof typeof quickCapture;
