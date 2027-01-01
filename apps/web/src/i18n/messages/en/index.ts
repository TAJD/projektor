import { account } from "./account";
import { auditLog } from "./auditLog";
import { common } from "./common";
import { deployment } from "./deployment";
import { feedback } from "./feedback";
import { help } from "./help";
import { issueDetail } from "./issueDetail";
import { issues } from "./issues";
import { pages } from "./pages";
import { planning } from "./planning";
import { projects } from "./projects";
import { quickCapture } from "./quickCapture";
import { quickSwitcher } from "./quickSwitcher";
import { settings } from "./settings";
import { share } from "./share";
import { shared } from "./shared";
import { shell } from "./shell";
import { ui } from "./ui";
import { wiki } from "./wiki";

/**
 * English is the source catalog and the fallback. Every other locale must have
 * the same key set, which `messages/tr/index.ts` enforces at type-check time.
 */
export const en = {
	...common,
	...deployment,
	...shell,
	...account,
	...auditLog,
	...pages,
	...help,
	...shared,
	...share,
	...ui,
	...issues,
	...issueDetail,
	...wiki,
	...settings,
	...projects,
	...quickCapture,
	...quickSwitcher,
	...planning,
	...feedback,
} as const;

export type MessageKey = keyof typeof en;

/** Area modules, before merging. Tests use this to check key prefixes and overlaps. */
export const enAreas = {
	common,
	deployment,
	shell,
	account,
	auditLog,
	pages,
	help,
	shared,
	share,
	ui,
	issues,
	issueDetail,
	wiki,
	settings,
	projects,
	quickCapture,
	quickSwitcher,
	planning,
	feedback,
} as const;

export type MessageAreaName = keyof typeof enAreas;
