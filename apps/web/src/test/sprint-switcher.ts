import { vi } from "vitest";
import type { SprintDetail } from "../islands/issue-list/SprintBannerSection";
import type { SprintSwitcher } from "../islands/issue-list/useSprintSwitcher";

/** The banner's view of one open sprint, in a project with no sprint fields. */
export function stubSwitcher(current: SprintDetail | undefined): SprintSwitcher {
	return {
		sprints: current ? [current] : [],
		offered: current ? [current] : [],
		fields: [],
		choices: {},
		members: null,
		current,
		filterSprintId: current?.id ?? "",
		unmatched: false,
		inBanner: !!current,
		setChoices: vi.fn(),
		pick: vi.fn(),
		pickFromToolbar: vi.fn(),
		clear: vi.fn(),
		focusSwitcher: { current: false },
	};
}
