/** Values that can be interpolated into a message. */
export type MessageParams = Record<string, string | number | null | undefined>;

/**
 * A flat message catalog. Keys are validated against the English catalog;
 * non-English catalogs may omit messages, which fall back to English.
 */
export type MessageCatalog = Partial<Record<string, string>>;

export type TextDirection = "ltr" | "rtl";

export interface LocaleDefinition {
	/** BCP 47 language tag, used for `lang` and `Intl` calls. */
	code: string;
	/** Name shown in the language selector, written in the language itself. */
	label: string;
	/** Defaults to `ltr`. */
	dir?: TextDirection;
	/** Loads the catalog. Non-English catalogs are dynamically imported. */
	load: () => Promise<MessageCatalog> | MessageCatalog;
}
