// When the AI is on, raw speech never goes into the fields. Each turn's committed lines are kept,
// and a short pause after the last one (or leaving the turn) asks the AI to rebuild that turn's
// fields from all of them, the same rhythm as the current board. The person presenting only talks
// and moves on. Pure and timer-injected so the tests can drive it.

/** Wait this long after the last committed line before tidying. */
export const TIDY_QUIET_MS = 2500;
/** At most one tidy of the same turn this often (calls and budget). */
export const TIDY_MIN_GAP_MS = 6000;
/** The tail of a long turn that is sent. */
export const TIDY_TRANSCRIPT_MAX = 15_000;

export interface TidyDeps {
	/** Run the AI on a turn's whole transcript; resolves when its result has been applied. */
	run: (key: string, transcript: string) => Promise<void>;
	/** The AI failed for the day: the screen falls back to placing the raw lines. */
	fail: (key: string, lines: string[]) => void;
	now?: () => number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (t: unknown) => void;
}

interface Turn {
	lines: string[];
	done: number;
	lastAt: number;
	running: boolean;
	again: boolean;
	timer: unknown;
}

export function createTidy(deps: TidyDeps) {
	const now = deps.now ?? Date.now;
	const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
	const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
	const turns = new Map<string, Turn>();
	let failed = false;
	const turnOf = (key: string) => {
		let t = turns.get(key);
		if (!t) {
			t = {
				lines: [],
				done: 0,
				lastAt: Number.NEGATIVE_INFINITY,
				running: false,
				again: false,
				timer: null,
			};
			turns.set(key, t);
		}
		return t;
	};
	async function run(key: string) {
		const t = turnOf(key);
		if (failed || t.lines.length === t.done) return;
		if (t.running) {
			t.again = true;
			return;
		}
		t.running = true;
		t.lastAt = now();
		const sent = t.lines.length;
		try {
			await deps.run(key, t.lines.join("\n").slice(-TIDY_TRANSCRIPT_MAX));
			t.done = Math.max(t.done, sent);
		} catch {
			failed = true;
			for (const [k, turn] of turns) {
				clearTimer(turn.timer);
				if (turn.lines.length > turn.done) deps.fail(k, turn.lines.slice(turn.done));
				turn.done = turn.lines.length;
			}
		} finally {
			t.running = false;
		}
		if (t.again) {
			t.again = false;
			schedule(key, false);
		}
	}
	function schedule(key: string, final: boolean) {
		const t = turnOf(key);
		clearTimer(t.timer);
		const wait = final ? 0 : Math.max(TIDY_QUIET_MS, t.lastAt + TIDY_MIN_GAP_MS - now());
		t.timer = setTimer(() => void run(key), wait);
	}
	return {
		/** Whether the AI has failed this session (lines then go in raw). */
		get failed() {
			return failed;
		},
		/** A committed line of a turn. */
		add(key: string, line: string) {
			if (!line.trim()) return;
			if (failed) {
				deps.fail(key, [line]);
				return;
			}
			turnOf(key).lines.push(line);
			schedule(key, false);
		},
		/** The turn ended: tidy what is left right away. */
		finish(key: string) {
			const t = turns.get(key);
			if (t && t.lines.length > t.done && !failed) schedule(key, true);
		},
		stop() {
			for (const t of turns.values()) clearTimer(t.timer);
		},
	};
}

/** The work trace and open tasks as plain lines for the AI. */
export function activityText(
	trace: { ref: string; title: string; change: string }[] | undefined,
	tasks: { ref: string; title: string; status: string }[] | undefined
): string {
	return [
		...(trace ?? []).map((t) => `${t.ref} ${t.title}: ${t.change}`),
		...(tasks ?? []).map((t) => `担当: ${t.ref} ${t.title}（${t.status}）`),
	]
		.join("\n")
		.slice(0, 2000);
}

/** New memo items not already in the note, one per line. */
export function addItems(body: string, items: string[]): string {
	const have = new Set(
		body
			.split("\n")
			.map((l) => l.trim())
			.filter(Boolean)
	);
	const fresh = items.map((i) => i.trim()).filter((i) => i && !have.has(i));
	if (!fresh.length) return body;
	return body ? `${body}\n${fresh.join("\n")}` : fresh.join("\n");
}
