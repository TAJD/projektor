import type { MessageKey } from "../en";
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
 * Turkish is the first additional locale. Non-English catalogs may leave
 * messages out; missing keys fall back to the English source at runtime.
 * Unknown keys, including misspelled ones, are still TypeScript errors.
 */
export const tr = {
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
} satisfies Partial<Record<MessageKey, string>>;

export const trAreas = {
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
