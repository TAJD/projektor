// The Sprints list for project SCRUM: the sprints still to run first, the finished ones
// folded below (newest first). The rows themselves are Projektor's (passed in as `children`).
import type { ComponentChildren } from "preact";

interface SprintLike {
	id: string;
	status: "planned" | "active" | "completed";
	startDate: number | null;
	createdAt: number;
}

export default function SchoolSprintList<S extends SprintLike>({
	sprints,
	children,
}: {
	sprints: S[];
	children: (list: S[]) => ComponentChildren;
}) {
	const open = sprints.filter((s) => s.status !== "completed");
	const done = sprints
		.filter((s) => s.status === "completed")
		.sort((a, b) => (b.startDate ?? b.createdAt) - (a.startDate ?? a.createdAt));
	return (
		<div>
			{open.length > 0 && children(open)}
			{done.length > 0 && (
				<details class="mt-4" data-finished-sprints>
					<summary class="cursor-pointer text-sm text-text-muted mb-3">
						終わった Sprint（{done.length}）
					</summary>
					{children(done)}
				</details>
			)}
		</div>
	);
}
