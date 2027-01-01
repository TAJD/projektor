import { formatMessage } from "../i18n/format";
import { locale } from "../i18n/runtime";
import type { MessageParams } from "../i18n/types";

// Kept with the editor rather than in the global catalogs, which every page downloads.
export const en = {
	"editor.content": "Page content",
	"editor.placeholder": "Type / for blocks, [[ to link a page",
	"editor.keys":
		"Alt+F10 goes to the toolbar. Alt+Shift+Up or Down moves the block. Press Escape, then Tab, to leave.",
	"editor.leaveHint": "Press Tab to leave the editor.",
	"editor.toolbar": "Formatting",
	"editor.bold": "Bold",
	"editor.italic": "Italic",
	"editor.code": "Code",
	"editor.link": "Link",
	"editor.block": "Block",
	"editor.blockActions": "Block actions",
	"editor.moveUp": "Move up",
	"editor.moveDown": "Move down",
	"editor.duplicate": "Duplicate",
	"editor.delete": "Delete",
	"editor.addBelow": "Add block below",
	"editor.moved": "Block moved to position {position} of {count}.",
	"editor.atTop": "The block is already first.",
	"editor.atBottom": "The block is already last.",
	"editor.duplicated": "Block duplicated.",
	"editor.deleted": "Block deleted.",
	"editor.linkAddress": "Link address",
	"editor.linkApply": "Apply",
	"editor.linkRemove": "Remove link",
	"editor.cancel": "Cancel",
	"editor.linkRefused": "Use a web or email address, or a path on this site.",
	"editor.blockMenu": "Insert a block",
	"editor.pageMenu": "Link to a page",
	"editor.noMatches": "No matches",
	"editor.text": "Text",
	"editor.heading": "Heading {level, number, integer}",
	"editor.bulletList": "Bullet list",
	"editor.numberedList": "Numbered list",
	"editor.checklist": "Checklist",
	"editor.quote": "Quote",
	"editor.codeBlock": "Code block",
	"editor.divider": "Divider",
	"editor.table": "Table",
	"editor.tableActions": "Table actions",
	"editor.rowAbove": "Add row above",
	"editor.rowBelow": "Add row below",
	"editor.columnLeft": "Add column left",
	"editor.columnRight": "Add column right",
	"editor.deleteRow": "Delete row",
	"editor.deleteColumn": "Delete column",
	"editor.alignLeft": "Align column left",
	"editor.alignCenter": "Align column centre",
	"editor.alignRight": "Align column right",
	"editor.rowAdded": "Row added.",
	"editor.rowDeleted": "Row deleted.",
	"editor.columnAdded": "Column added.",
	"editor.columnDeleted": "Column deleted.",
	"editor.alignedLeft": "Column aligned left.",
	"editor.alignedCenter": "Column aligned centre.",
	"editor.alignedRight": "Column aligned right.",
	"editor.diagram": "Diagram",
	"editor.markdownBlock": "Markdown block",
	"editor.editMarkdown": "Edit Markdown",
	"editor.done": "Done",
	"editor.file": "Image or file",
	"editor.filesLater": "Files can be added once this page has been created.",
	"editor.uploading": "Uploading {name}…",
	"editor.uploaded": "{name} added.",
	"editor.uploadFailed": "Couldn't add {name}: {reason}",
	"editor.retry": "Try again",
	"editor.dismiss": "Dismiss",
	"editor.imageDescription": "Image description",
	"editor.source": "Block Markdown",
	"editor.task": "Task done: {task}",
} as const;

export type EditorMessageKey = keyof typeof en;

// Add a language here only with translations someone can check (see the i18n guide);
// anything missing shows in English.
export const translations: Record<string, Partial<Record<EditorMessageKey, string>>> = {
	tr: {},
};

export function t(key: EditorMessageKey, params: MessageParams = {}): string {
	const own = translations[locale.value]?.[key];
	return formatMessage(own ?? en[key], params, own ? locale.value : "en", locale.value);
}
