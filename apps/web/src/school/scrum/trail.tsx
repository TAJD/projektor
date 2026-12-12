// The PR trail on screen: a count by state (merged / open / closed), and the one mark for a PBI
// that has left no trail at all (no Task and no PR). Shared by the Sprint page, ひと and the
// sprint review.

export const PR_STATES = [
	{ key: "merged", label: "マージ済み", color: "var(--color-status-done)" },
	{ key: "open", label: "オープン", color: "var(--color-accent)" },
	{ key: "closed", label: "クローズ", color: "var(--color-text-muted)" },
] as const;
export type PrCount = { open: number; merged: number; closed: number };

/** Counts PRs ({state}) by state. */
export function countPrs(prs: { state: string }[]): PrCount {
	const c: PrCount = { open: 0, merged: 0, closed: 0 };
	for (const p of prs) if (p.state in c) c[p.state as keyof PrCount]++;
	return c;
}

/** "PR n" and a dot with the count for each state there is; a dash when there are none. */
export function PrCounts({ prs }: { prs?: PrCount }) {
	const total = prs ? prs.open + prs.merged + prs.closed : 0;
	if (!prs || total === 0) return <div class="text-xs text-text-muted">—</div>;
	return (
		<div class="flex items-center gap-2 text-xs text-text-muted" data-prs={total}>
			<span>PR {total}</span>
			{PR_STATES.filter((s) => prs[s.key] > 0).map((s) => (
				<span
					key={s.key}
					class="inline-flex items-center gap-[2px]"
					title={`${s.label} ${prs[s.key]}`}
				>
					<span class="inline-block w-2 h-2 rounded-full" style={{ background: s.color }} />
					{prs[s.key]}
				</span>
			))}
		</div>
	);
}

/** A PBI with no Task and no PR: one red dot where the PR count would be. */
export function NoTrace() {
	return (
		<div class="flex items-center" data-no-trace title="跡なし">
			<span
				class="inline-block w-2 h-2 rounded-full"
				style={{ background: "var(--color-danger-text, #dc2626)" }}
				role="img"
				aria-label="跡なし"
			/>
		</div>
	);
}

/** PR count, or the no-trace mark when the PBI has neither Tasks nor PRs. */
export function Trail({ prs, tasks }: { prs?: PrCount; tasks?: number }) {
	const total = prs ? prs.open + prs.merged + prs.closed : 0;
	if (total === 0 && tasks === 0) return <NoTrace />;
	return <PrCounts prs={prs} />;
}
