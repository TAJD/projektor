import { useEffect, useState } from "preact/hooks";
import {
	matchesChoices,
	readChoices,
	type SprintChoices,
	sameChoices,
	useMembers,
	useSprintFields,
	validChoices,
	writeChoices,
} from "./fields";
import type { SprintRecord } from "./types";

function urlWith(choices: SprintChoices): string {
	const qs = writeChoices(window.location.search, choices);
	return `${window.location.pathname}${qs ? `?${qs}` : ""}`;
}

/** PROJ-1281: the sprints page's field dropdowns, kept in the address. */
export function useSprintListFields<T extends SprintRecord>(
	projectId: string | null,
	sprints: readonly T[],
	workspaceSlug: string | undefined
) {
	const [choices, setChoices] = useState<SprintChoices>(() =>
		typeof window === "undefined" ? {} : readChoices(window.location.search)
	);
	const { fields, loaded } = useSprintFields(projectId, workspaceSlug);
	const members = useMembers(
		workspaceSlug,
		fields.some((f) => f.type === "user")
	);

	useEffect(() => {
		if (!loaded) return;
		const valid = validChoices(choices, fields);
		if (sameChoices(valid, choices)) return;
		setChoices(valid);
		history.replaceState(history.state, "", urlWith(valid));
	}, [loaded, fields, choices]);

	function choose(next: SprintChoices) {
		if (sameChoices(next, choices)) return;
		// Keeps history.state, so Astro's router reloads the page on Back.
		history.pushState(history.state, "", urlWith(next));
		setChoices(next);
	}

	return {
		fields,
		loaded,
		members,
		choices,
		choose,
		matching: sprints.filter((s) => matchesChoices(s, choices)),
	};
}
