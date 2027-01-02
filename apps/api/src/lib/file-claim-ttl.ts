// PROJ-928: an agentless claim (agentId null) has no
// heartbeat to judge staleness by, so it used to be treated as live forever, reclaimable
// only via `force`. This TTL bounds that: after it elapses since claimedAt, the claim is
// reclaimed by the next claimer the same way a dead agent's claim is. Configurable via
// FILE_CLAIM_TTL_SECONDS (default 24h); invalid/non-positive values fall back to it.
//
// The raw env value is parsed once, in ctxFromHono, into ctx.config. The env itself never goes
// on ServiceCtx, which would hand every tool every secret and binding.
export const DEFAULT_FILE_CLAIM_TTL_SECONDS = 24 * 60 * 60;

export function parseFileClaimTtlSeconds(raw: string | undefined): number {
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 ? n : DEFAULT_FILE_CLAIM_TTL_SECONDS;
}
