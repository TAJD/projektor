// Switching speakers by voice (fork-only). Wraps phrases.js's voiceCue with the screen's
// rules: weak cues (a bare name, "以上です") wait for committed text and are ignored right
// after a switch, so a stray word never bounces the turn around.
import type { DailyMember } from "./model";
import { voiceCue } from "./phrases.js";

/** A weak cue this soon after a switch is ignored. */
export const WEAK_COOLDOWN_MS = 6000;

export interface CueAction {
	/** A member's userId, "next" for the next turn, or null when the cue names the current speaker. */
	to: string | "next" | null;
	/** Words before the cue (still the current speaker's). */
	before: string;
	/** Words after the cue (the new speaker's). */
	rest: string;
}

export function cueAction(
	text: string,
	final: boolean,
	members: DailyMember[],
	current: string | null,
	lastSwitchAt: number,
	now: number
): CueAction | null {
	const cue = voiceCue(
		text,
		members.map((m) => ({ login: m.userId, names: m.callNames })),
		{ final }
	) as {
		login: string | null;
		advance: boolean;
		weak: boolean;
		before: string;
		rest: string;
	} | null;
	if (!cue) return null;
	if (cue.weak && (!final || now - lastSwitchAt < WEAK_COOLDOWN_MS)) return null;
	const to = cue.advance ? "next" : cue.login;
	return { to: to === current ? null : to, before: cue.before, rest: cue.rest };
}
