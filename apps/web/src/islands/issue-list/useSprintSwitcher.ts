import { useEffect, useRef } from "preact/hooks";
import { setDocumentTitleText } from "../../i18n";
import type { BacklogSprint } from "../board-utils";
import {
	matchesChoices,
	type SprintChoices,
	sameChoices,
	useMembers,
	useSprintFields,
	validChoices,
} from "../sprint/fields";
import type { useIssueFilters } from "./useIssueFilters";
import type { useIssueListData } from "./useIssueListData";

function firstActive(sprints: readonly BacklogSprint[], choices: SprintChoices): string {
	return sprints.find((s) => s.status === "active" && matchesChoices(s, choices))?.id ?? "";
}

/** PROJ-1281: what the board's sprint and sprint-field dropdowns show and do. */
export function useSprintSwitcher(
	workspaceSlug: string | undefined,
	filters: ReturnType<typeof useIssueFilters>,
	data: ReturnType<typeof useIssueListData>
) {
	const { filterSprintId, filterProject, sprintChoices: choices, routeSprint } = filters;
	const { sprints, sprintsFetched, missingSprintId, sprintDetail } = data;
	const projectId =
		data.projects.find((p) => p.key === filterProject)?.id ?? sprintDetail?.projectId;
	const { fields, loaded: fieldsLoaded } = useSprintFields(projectId, workspaceSlug);
	const members = useMembers(
		workspaceSlug,
		fields.some((f) => f.type === "user")
	);
	const hasChoices = Object.keys(choices).length > 0;
	// The list row stands in while the detail of a newly picked sprint loads.
	const current =
		sprintDetail?.id === filterSprintId
			? sprintDetail
			: (sprints.find((s) => s.id === filterSprintId) as typeof sprintDetail | undefined);
	const offered = sprints.filter((s) => matchesChoices(s, choices));
	const focusSwitcher = useRef(false);

	// Brings an address that no longer makes sense back to one that does.
	useEffect(() => {
		if (filterSprintId && missingSprintId === filterSprintId) {
			filters.setFilterSprintId("");
			return;
		}
		if (!hasChoices || !fieldsLoaded || !sprintsFetched) return;
		const selected = sprints.find((s) => s.id === filterSprintId);
		let kept = validChoices(choices, fields);
		// The sprint in the address wins over choices it doesn't match.
		if (filterSprintId) {
			kept = Object.fromEntries(
				Object.entries(kept).filter(
					([key, value]) => selected && matchesChoices(selected, { [key]: value })
				)
			);
		}
		if (!sameChoices(kept, choices)) {
			filters.setSprintChoices(kept);
			return;
		}
		if (!filterSprintId) {
			const match = firstActive(sprints, kept);
			if (match) filters.setFilterSprintId(match);
		}
	}, [filterSprintId, missingSprintId, choices, fields, fieldsLoaded, sprints, sprintsFetched]);

	// A sprint page is titled after its sprint; keep up when another is picked.
	const currentName = current?.name;
	useEffect(() => {
		if (routeSprint && currentName) {
			setDocumentTitleText(`${currentName} — ${routeSprint.projectKey}`);
		}
	}, [currentName, routeSprint]);

	function setChoices(next: SprintChoices) {
		const picked = Object.entries(next).some(([key, value]) => choices[key] !== value);
		const keep = !picked && filterSprintId;
		const open = Object.keys(next).length > 0 ? firstActive(sprints, next) : "";
		filters.chooseSprint(keep || open, next);
	}

	return {
		sprints,
		offered,
		fields,
		choices,
		members,
		current,
		filterSprintId,
		/** Field choices are set but no sprint is open. */
		unmatched: !filterSprintId && hasChoices,
		/** The banner holds the sprint dropdown, so the toolbar must not. */
		inBanner: filterSprintId ? !!current || !sprintsFetched : hasChoices,
		setChoices,
		pick: (sprintId: string) => filters.chooseSprint(sprintId, choices),
		pickFromToolbar: (sprintId: string) => {
			focusSwitcher.current = !!sprintId;
			filters.chooseSprint(sprintId, {});
		},
		clear: () => filters.chooseSprint("", {}),
		focusSwitcher,
	};
}

export type SprintSwitcher = ReturnType<typeof useSprintSwitcher>;
