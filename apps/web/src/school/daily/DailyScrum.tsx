// The school daily scrum screen (fork-only). One big start button runs the clock (and,
// from the voice module, the microphone); the turns go general → each member → teacher;
// each member's yesterday / today / blockers sit side by side so all three fit at 100%
// on a PC. Keys: ↑ ← K PageUp back, ↓ → J PageDown on.
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ApiError, apiFetch } from "../../utils/api-client";
import "./daily.css";
import { cueAction } from "./cues";
import { BEAT_MS, connectLive, type LiveMessage, tabId } from "./live";
import {
	clock,
	DAILY_LIMIT_MS,
	type DailyEntry,
	type DailyMember,
	type DailyView,
	dayLabel,
	FIELDS,
	type Field,
	GENERAL,
	keyStep,
	phaseKeys,
	statusWord,
	stepPhase,
	suggestion,
	TEACHER,
	TURN_GUIDE_MS,
} from "./model";
import { routeSegments } from "./phrases.js";
import { putInSheet } from "./sheet";
import { activityText, addItems, createTidy } from "./tidy";
import { startVoice, type VoiceState } from "./voice";

const END = "end";
type NotePhase = "general" | "teacher";
type Fields = Record<Field, string>;
const EMPTY: Fields = { yesterday: "", today: "", blockers: "" };
/** The AI is used only on today's daily, by someone who can write. */
const aiOn = (v: DailyView | null) => !!v?.features?.ai && v.canWrite && v.date === v.today;
const VOICE_LABEL: Record<VoiceState, string> = {
	connecting: "マイクをつないでいます",
	listening: "聞き取り中",
	reconnecting: "つなぎ直しています",
	stopped: "",
	failed: "マイクがつながりません",
};
/** Events other modules (voice, captions, the classroom mic) use to drive the screen. */
export const CAPTION_EVENT = "school-daily:caption";
export const STEP_EVENT = "school-daily:step";
export const START_EVENT = "school-daily:start";

interface Props {
	workspaceSlug?: string;
}

function Avatar({ member, size }: { member: DailyMember | undefined; size: "sm" | "md" | "lg" }) {
	if (!member) return null;
	if (member.avatar)
		return <img class={`sd-avatar sd-avatar-${size}`} src={member.avatar} alt="" />;
	return (
		<span class={`sd-avatar sd-avatar-${size} sd-avatar-initial`} aria-hidden="true">
			{[...member.name][0] ?? "?"}
		</span>
	);
}

function readDate(): string | undefined {
	if (typeof window === "undefined") return undefined;
	const d = new URLSearchParams(window.location.search).get("date");
	return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined;
}

export default function DailyScrum({ workspaceSlug }: Props) {
	const [view, setView] = useState<DailyView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [phase, setPhase] = useState<string | null>(null);
	const [startedAt, setStartedAt] = useState<number | null>(null);
	const [now, setNow] = useState(Date.now());
	const [laps, setLaps] = useState<Record<string, number>>({});
	const [caption, setCaption] = useState("");
	const [noteDrafts, setNoteDrafts] = useState<Partial<Record<NotePhase, string>>>({});
	const [voiceState, setVoiceState] = useState<VoiceState | null>(null);
	const voice = useRef<{ stop: () => void } | null>(null);
	const phaseRef = useRef<string | null>(null);
	const viewRef = useRef<DailyView | null>(null);
	const routedField = useRef<Field | null>(null);
	const heard = useRef("");
	const lastSwitch = useRef(0);
	const switchTo = useRef<(to: string) => void>(() => {});
	const [drafts, setDrafts] = useState<Record<string, Partial<Record<Field, string>>>>({});
	const lapStart = useRef<number | null>(null);
	const saveTimer = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
	const date = useMemo(readDate, []);
	const [aiHints, setAiHints] = useState<Record<string, Fields>>({});
	const draftsRef = useRef(drafts);
	draftsRef.current = drafts;
	const noteDraftsRef = useRef(noteDrafts);
	noteDraftsRef.current = noteDrafts;
	/** What a turn's fields held before its first tidy; the AI keeps it and adds what was said. */
	const kept = useRef<Record<string, Fields>>({});
	const tidy = useRef<ReturnType<typeof createTidy> | null>(null);
	const asked = useRef(new Set<string>());
	const noteTimer = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
	// The live room: who runs today's daily, the classroom mic, and the words it hears for us.
	const live = useRef<ReturnType<typeof connectLive> | null>(null);
	const tab = useRef(tabId());
	const you = useRef<string | null>(null);
	const liveHost = useRef<{ id: string; phase: string | null } | null>(null);
	const amHost = useRef(false);
	const session = useRef<string | null>(null);
	const [mic, setMic] = useState<{ state: string; session?: string } | null>(null);
	const micRef = useRef(mic);
	const takeMic = (v: unknown) => {
		micRef.current = (v as typeof mic) ?? null;
		setMic(micRef.current);
	};
	const captionLines = useRef<string[]>([]);
	const [sheet, setSheet] = useState<{ busy: boolean; text: string }>({ busy: false, text: "" });

	const load = useCallback(async () => {
		try {
			const q = date ? `?date=${date}` : "";
			setView(await apiFetch<DailyView>(`/api/school/daily${q}`, { workspaceSlug }));
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [date, workspaceSlug]);
	useEffect(() => {
		void load();
	}, [load]);

	const members = view?.members ?? [];
	const keys = useMemo(() => [...phaseKeys(members), END], [members]);
	const absent = useMemo(
		() => new Set(members.filter((m) => view?.entries[m.userId]?.absent).map((m) => m.userId)),
		[members, view]
	);
	const member = members.find((m) => m.userId === phase);

	// Clock: tick once a second while running, and close the current lap on every move.
	useEffect(() => {
		if (startedAt === null || phase === END) return;
		const t = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(t);
	}, [startedAt, phase]);
	const closeLap = useCallback((key: string | null) => {
		if (key === null || lapStart.current === null) return;
		const spent = Date.now() - lapStart.current;
		setLaps((l) => ({ ...l, [key]: (l[key] ?? 0) + spent }));
		lapStart.current = Date.now();
	}, []);

	phaseRef.current = phase;
	viewRef.current = view;

	// A committed transcript lands in the current speaker's fields: "昨日は…" / "今日は…" / "困っているのは…"
	// pick the field, and text without a lead-in goes on in the field last used.
	const placeRaw = useCallback((key: string, text: string) => {
		const v = viewRef.current;
		if (!text || !v?.canWrite || key === END) return;
		if (key === GENERAL || key === TEACHER) {
			const k = key as NotePhase;
			setNoteDrafts((d) => {
				const cur = d[k] ?? v.notes[k].body;
				return { ...d, [k]: cur ? `${cur}\n${text}` : text };
			});
			return;
		}
		const parts = routeSegments(text, routedField.current) as {
			field: Field | null;
			text: string;
		}[];
		setDrafts((d) => {
			const next = { ...d[key] };
			for (const part of parts) {
				if (!part.field) continue;
				routedField.current = part.field;
				const cur = next[part.field] ?? v.entries[key]?.[part.field] ?? "";
				next[part.field] = cur ? `${cur}\n${part.text}` : part.text;
			}
			return { ...d, [key]: next };
		});
	}, []);
	const fieldsOf = (key: string): Fields => {
		const e = viewRef.current?.entries[key];
		const d = draftsRef.current[key];
		return {
			yesterday: d?.yesterday ?? e?.yesterday ?? "",
			today: d?.today ?? e?.today ?? "",
			blockers: d?.blockers ?? e?.blockers ?? "",
		};
	};
	const route = useCallback(
		(text: string) => {
			const key = phaseRef.current;
			const v = viewRef.current;
			if (!text || !key || !v?.canWrite || key === END) return;
			if (aiOn(v) && tidy.current && !tidy.current.failed) {
				if (key !== GENERAL && key !== TEACHER && !(key in kept.current))
					kept.current[key] = fieldsOf(key);
				tidy.current.add(key, text);
				return;
			}
			placeRaw(key, text);
		},
		[placeRaw]
	);
	const ai = useCallback(
		<T,>(body: Record<string, unknown>) =>
			apiFetch<{ result: T }>("/api/school/daily/ai", { workspaceSlug, method: "POST", body }),
		[workspaceSlug]
	);
	const terms = (v: DailyView) => v.members.flatMap((m) => m.callNames).join("\n");
	const terms30 = () => (viewRef.current?.members ?? []).flatMap((m) => m.callNames).slice(0, 30);

	// The AI's side of the daily: tidy each turn from what was said, draft before each speaker, warm up once.
	const aiReady = aiOn(view);
	useEffect(() => {
		if (!aiReady) return;
		tidy.current = createTidy({
			run: async (key, transcript) => {
				const v = viewRef.current;
				if (!v) return;
				if (key === GENERAL || key === TEACHER) {
					const k = key as NotePhase;
					const current = noteDraftsRef.current[k] ?? v.notes[k].body;
					const r = await ai<{ items: string[] }>({
						mode: "memo",
						phase: k,
						transcript,
						current,
						terms: terms(v),
					});
					setNoteDrafts((d) => ({ ...d, [k]: addItems(d[k] ?? v.notes[k].body, r.result.items) }));
					return;
				}
				const r = await ai<Fields>({
					mode: "tidy",
					name: v.members.find((m) => m.userId === key)?.name ?? "",
					plan: v.previous[key]?.today ?? "",
					activity: activityText(v.trace[key], v.tasks[key]),
					terms: terms(v),
					transcript,
					...(kept.current[key] ?? EMPTY),
				});
				// Someone typing in this turn's fields wins; the next tidy catches up.
				const el = document.activeElement as HTMLElement | null;
				if (el?.tagName === "TEXTAREA" && el.closest(`[data-turn="${CSS.escape(key)}"]`)) return;
				setDrafts((d) => ({ ...d, [key]: { ...d[key], ...r.result } }));
			},
			fail: (key, lines) => {
				for (const line of lines) placeRaw(key, line);
			},
		});
		void ai({ mode: "warm" }).catch(() => {});
		return () => tidy.current?.stop();
	}, [aiReady, ai, placeRaw]);

	/** Send what is heard to the other screens (the screen running the daily only). */
	const relayCaption = (partial: string) => {
		if (!amHost.current || !phaseRef.current || phaseRef.current === END) return;
		live.current?.send({
			t: "caption",
			phase: phaseRef.current,
			lines: captionLines.current.slice(-3),
			partial,
		});
	};
	const hearPartial = useCallback((t: string) => {
		setCaption(t || heard.current);
		relayCaption(t);
		// A strong cue ("ハルトです", "アオイさんお願いします") switches before the text is committed.
		const v = viewRef.current;
		const a = v && cueAction(t, false, v.members, phaseRef.current, lastSwitch.current, Date.now());
		if (a?.to) switchTo.current(a.to);
	}, []);
	const hearCommitted = useCallback(
		(t: string) => {
			const v = viewRef.current;
			const a =
				v && cueAction(t, true, v.members, phaseRef.current, lastSwitch.current, Date.now());
			const shown = a ? a.rest : t;
			if (!a) route(t);
			else {
				route(a.before);
				if (a.to) switchTo.current(a.to);
				route(a.rest);
			}
			heard.current = shown;
			setCaption(shown);
			if (shown) captionLines.current = [...captionLines.current, shown].slice(-3);
			relayCaption("");
		},
		[route]
	);

	const startListening = useCallback(() => {
		const v = viewRef.current;
		if (!v?.features?.voice || !v.canWrite || voice.current) return;
		voice.current = startVoice({
			workspaceSlug,
			keyterms: v.members.flatMap((m) => m.callNames).slice(0, 30),
			onPartial: hearPartial,
			onCommitted: hearCommitted,
			onState: setVoiceState,
		});
	}, [workspaceSlug, hearPartial, hearCommitted]);
	const stopListening = useCallback(() => {
		voice.current?.stop();
		voice.current = null;
	}, []);
	useEffect(() => stopListening, [stopListening]);

	const start = useCallback(() => {
		const v = viewRef.current;
		const other = liveHost.current && liveHost.current.id !== you.current ? liveHost.current : null;
		if (other) {
			// Another screen runs today's daily: this one follows its turn and captions.
			const t = Date.now();
			setStartedAt(t);
			setNow(t);
			lapStart.current = t;
			setPhase(other.phase ?? GENERAL);
			return;
		}
		// The classroom mic, when it is in the room, listens instead of this screen's microphone.
		const m = micRef.current;
		if (m && m.state !== "error" && v?.canWrite && live.current) {
			session.current = tabId();
			setVoiceState("connecting");
		} else startListening();
		amHost.current = !!live.current;
		live.current?.send({
			t: "claim",
			phase: GENERAL,
			tab: tab.current,
			...(session.current ? { listen: session.current, terms: terms30() } : {}),
		});
		const t = Date.now();
		setStartedAt(t);
		setNow(t);
		lapStart.current = t;
		setPhase(GENERAL);
		window.dispatchEvent(new CustomEvent("school-daily:started"));
	}, [startListening]);

	const go = useCallback(
		(delta: 1 | -1) => {
			const cur = phaseRef.current;
			if (cur === null) return;
			const next = stepPhase(keys, cur, delta, absent);
			if (next === cur) return;
			tidy.current?.finish(cur);
			closeLap(cur);
			phaseRef.current = next;
			lastSwitch.current = Date.now();
			setCaption("");
			heard.current = "";
			routedField.current = null;
			setPhase(next);
			if (amHost.current)
				live.current?.send({ t: next === END ? "release" : "phase", phase: next });
			if (next === END) {
				amHost.current = false;
				session.current = null;
				stopListening();
				setNow(Date.now());
				window.dispatchEvent(new CustomEvent("school-daily:ended"));
			}
		},
		[keys, absent, closeLap, stopListening]
	);
	const jump = useCallback(
		(key: string) => {
			const cur = phaseRef.current;
			if (cur === null || key === cur) return;
			tidy.current?.finish(cur);
			closeLap(cur);
			phaseRef.current = key;
			lastSwitch.current = Date.now();
			setCaption("");
			heard.current = "";
			routedField.current = null;
			setPhase(key);
			if (amHost.current) live.current?.send({ t: "phase", phase: key });
		},
		[closeLap]
	);
	switchTo.current = (to: string) => (to === "next" ? go(1) : jump(to));

	// Today's live room: follow the screen that runs the daily, hear through the classroom mic, and
	// pick up what other screens saved.
	const liveDate = view && view.date === view.today ? view.date : null;
	useEffect(() => {
		if (!liveDate) return;
		const onMessage = (m: LiveMessage) => {
			switch (m.t) {
				case "hello":
				case "host": {
					if (m.t === "hello") you.current = String(m.you ?? "");
					const h = m.host as { id: string; phase: string | null } | null | undefined;
					liveHost.current = h ?? null;
					if ("mic" in m) takeMic(m.mic);
					// Following another screen: take its turn as it moves.
					if (h && h.id !== you.current && !amHost.current && phaseRef.current !== null && h.phase)
						setPhase(h.phase);
					if (m.t === "hello" && amHost.current && phaseRef.current && phaseRef.current !== END)
						// Back after a reconnect: take the seat again with the same tab (and the same mic session).
						live.current?.send({
							t: "claim",
							phase: phaseRef.current,
							tab: tab.current,
							...(session.current ? { listen: session.current, terms: terms30() } : {}),
						});
					return;
				}
				case "denied":
					amHost.current = false;
					liveHost.current = (m.host as typeof liveHost.current) ?? null;
					return;
				case "mic":
					takeMic(m.mic);
					return;
				case "phase":
					if (!amHost.current && phaseRef.current !== null) {
						phaseRef.current = String(m.phase);
						setPhase(String(m.phase));
					}
					return;
				case "caption":
					if (!amHost.current && phaseRef.current !== null) {
						const lines = Array.isArray(m.lines) ? (m.lines as string[]) : [];
						setCaption(String(m.partial || lines[lines.length - 1] || ""));
					}
					return;
				case "heard":
					if (!amHost.current || m.session !== session.current) return;
					if (m.kind === "commit") hearCommitted(String(m.text ?? ""));
					else hearPartial(String(m.text ?? ""));
					return;
				case "saved":
					if (!amHost.current) void load();
					return;
			}
		};
		const conn = connectLive({ workspaceSlug, date: liveDate, onMessage });
		live.current = conn;
		const beat = setInterval(() => {
			if (amHost.current) conn.send({ t: "beat" });
		}, BEAT_MS);
		return () => {
			clearInterval(beat);
			if (amHost.current) conn.send({ t: "release" });
			conn.close();
			live.current = null;
		};
	}, [liveDate, workspaceSlug]);
	// The classroom mic's state is this screen's mic dot while it listens for us; if it fails, this
	// screen's own microphone takes over.
	useEffect(() => {
		if (!session.current || !amHost.current) return;
		const ours = mic?.session === session.current;
		if (!mic || mic.state === "error") {
			session.current = null;
			live.current?.send({ t: "claim", phase: phaseRef.current ?? GENERAL, tab: tab.current });
			startListening();
			return;
		}
		setVoiceState(
			ours && mic.state === "listening"
				? "listening"
				: ours && mic.state === "reconnecting"
					? "reconnecting"
					: "connecting"
		);
	}, [mic, startListening]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.altKey || e.ctrlKey || e.metaKey) return;
			const el = e.target as HTMLElement | null;
			const inText =
				!!el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.isContentEditable);
			const d = keyStep(e.key, inText);
			if (d === null || phase === null) return;
			e.preventDefault();
			go(d);
		};
		const onCaption = (e: Event) => setCaption(String((e as CustomEvent).detail ?? ""));
		const onStep = (e: Event) => {
			const d = (e as CustomEvent).detail as { delta?: 1 | -1; to?: string };
			if (d?.to) jump(d.to);
			else if (d?.delta) go(d.delta);
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener(CAPTION_EVENT, onCaption);
		window.addEventListener(STEP_EVENT, onStep);
		window.addEventListener(START_EVENT, start);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener(CAPTION_EVENT, onCaption);
			window.removeEventListener(STEP_EVENT, onStep);
			window.removeEventListener(START_EVENT, start);
		};
	}, [phase, go, jump, start]);

	const save = useCallback(
		async (userId: string) => {
			if (!view) return;
			const fields = drafts[userId];
			if (!fields) return;
			const entry = view.entries[userId];
			try {
				const saved = await apiFetch<DailyEntry>(
					`/api/school/daily/entries/${view.date}/${encodeURIComponent(userId)}`,
					{
						workspaceSlug,
						method: "PUT",
						body: { rev: entry?.rev ?? 0, fields },
					}
				);
				setView((v) => (v ? { ...v, entries: { ...v.entries, [userId]: saved } } : v));
				setDrafts((d) => {
					const { [userId]: _, ...rest } = d;
					return rest;
				});
			} catch (e) {
				// Another screen saved first: take theirs, keep our draft on top, and try again on the next edit.
				if (e instanceof ApiError && e.status === 409) await load();
				else setError(e instanceof Error ? e.message : String(e));
			}
		},
		[view, drafts, workspaceSlug, load]
	);
	const saveNote = useCallback(
		async (key: NotePhase) => {
			const body = noteDrafts[key];
			if (!view || body === undefined) return;
			try {
				const saved = await apiFetch<{ body: string; rev: number }>(
					`/api/school/daily/notes/${view.date}/${key}`,
					{ workspaceSlug, method: "PUT", body: { rev: view.notes[key].rev, body } }
				);
				setView((v) => (v ? { ...v, notes: { ...v.notes, [key]: saved } } : v));
				setNoteDrafts((d) => {
					const { [key]: _, ...rest } = d;
					return rest;
				});
			} catch (e) {
				if (e instanceof ApiError && e.status === 409) await load();
				else setError(e instanceof Error ? e.message : String(e));
			}
		},
		[view, noteDrafts, workspaceSlug, load]
	);
	const editNote = (key: NotePhase, value: string) =>
		setNoteDrafts((d) => ({ ...d, [key]: value }));
	const edit = (userId: string, field: Field, value: string) => {
		setDrafts((d) => ({ ...d, [userId]: { ...d[userId], [field]: value } }));
		clearTimeout(saveTimer.current[userId]);
		saveTimer.current[userId] = setTimeout(() => void save(userId), 800);
	};
	useEffect(() => {
		// Save pending drafts once the debounce settles (the timer above closes over an older `save`).
		for (const userId of Object.keys(drafts)) {
			clearTimeout(saveTimer.current[userId]);
			saveTimer.current[userId] = setTimeout(() => void save(userId), 800);
		}
	}, [drafts, save]);
	useEffect(() => {
		// Notes filled from speech save the same way.
		for (const key of Object.keys(noteDrafts)) {
			clearTimeout(noteTimer.current[key]);
			noteTimer.current[key] = setTimeout(() => void saveNote(key as NotePhase), 800);
		}
	}, [noteDrafts, saveNote]);
	useEffect(() => {
		// A draft from the AI for the speaker whose fields are still empty, shown as the placeholders.
		const v = viewRef.current;
		if (!aiReady || !v || !phase || phase === END || phase === GENERAL || phase === TEACHER) return;
		if (asked.current.has(phase)) return;
		const e = v.entries[phase];
		if (e && (e.yesterday || e.today || e.blockers || e.absent)) return;
		asked.current.add(phase);
		const key = phase;
		void ai<Fields>({
			mode: "suggest",
			name: v.members.find((m) => m.userId === key)?.name ?? "",
			plan: v.previous[key]?.today ?? "",
			activity: activityText(v.trace[key], v.tasks[key]),
		})
			.then((r) => setAiHints((h) => ({ ...h, [key]: r.result })))
			.catch(() => {});
	}, [aiReady, phase, ai]);

	/** 管理簿へ入れる: save what is still a draft, then one request for the day. */
	const toSheet = async () => {
		if (!view || sheet.busy) return;
		// Open the tab on the press (after an await the browser blocks it); it moves to the rows or closes.
		const tab = window.open("", "_blank");
		setSheet({ busy: true, text: "" });
		try {
			await Promise.all(Object.keys(drafts).map((id) => save(id)));
			const r = await putInSheet(view.date, {
				post: (body) =>
					apiFetch("/api/school/daily/sheet", { workspaceSlug, method: "POST", body }),
				get: (id) =>
					apiFetch(`/api/school/daily/sheet?id=${encodeURIComponent(id)}`, { workspaceSlug }),
			});
			if (r.link && tab) {
				tab.opener = null;
				tab.location.href = r.link;
			} else tab?.close();
			setSheet({ busy: false, text: r.text });
		} catch (e) {
			tab?.close();
			setSheet({ busy: false, text: e instanceof Error ? e.message : String(e) });
		}
	};

	if (error && !view) return <p class="sd-problem">{error}</p>;
	if (!view) return <div class="sd-loading" aria-busy="true" />;

	const total = startedAt === null ? 0 : now - startedAt;
	const lapNow = (key: string) =>
		(laps[key] ?? 0) +
		(key === phase && lapStart.current !== null && phase !== END ? now - lapStart.current : 0);
	const fieldValue = (userId: string, field: Field) =>
		drafts[userId]?.[field] ?? view.entries[userId]?.[field] ?? "";

	const head = (
		<header class="sd-head">
			<div class="sd-sprint">
				{view.sprint ? (
					<>
						<span class="sd-sprint-name">{view.sprint.name}</span>
						{view.sprint.day !== null && (
							<span class="sd-sprint-day">
								<b>{view.sprint.day}</b>日目<span class="sd-muted"> / {view.sprint.total}</span>
							</span>
						)}
					</>
				) : null}
				<span class="sd-date">{dayLabel(view.date)}</span>
				{view.event && <span class="sd-event">{view.event}</span>}
			</div>
			{startedAt !== null && (
				<div class="sd-clock" role="timer">
					{voiceState && voiceState !== "stopped" && (
						<span
							class="sd-mic"
							data-state={voiceState}
							role="status"
							aria-label={VOICE_LABEL[voiceState]}
							title={VOICE_LABEL[voiceState]}
						/>
					)}
					<b class={total > DAILY_LIMIT_MS ? "sd-over" : undefined}>{clock(total)}</b>
					<span class="sd-muted"> / 15:00</span>
				</div>
			)}
		</header>
	);

	if (phase === null) {
		return (
			<div class="sd-root">
				{head}
				<section class="sd-ready">
					<button type="button" class="sd-start" onClick={start} aria-keyshortcuts="Enter">
						<span class="sd-start-icon" aria-hidden="true" />
						始める
					</button>
					<ol class="sd-lineup" aria-label="発表の順">
						{members.map((m) => (
							<li key={m.userId} class={absent.has(m.userId) ? "sd-absent" : undefined}>
								<Avatar member={m} size="md" />
								<span>{m.name}</span>
							</li>
						))}
					</ol>
				</section>
			</div>
		);
	}

	const rail = (
		<nav class="sd-rail" aria-label="発表の順">
			<ol>
				{keys
					.filter((k) => k !== END)
					.map((k) => {
						const m = members.find((x) => x.userId === k);
						const label =
							k === GENERAL ? "全体の連絡" : k === TEACHER ? "先生の講評" : (m?.name ?? "");
						const spent = lapNow(k);
						return (
							<li key={k}>
								<button
									type="button"
									class="sd-turn"
									aria-current={k === phase ? "step" : undefined}
									data-absent={absent.has(k) || undefined}
									onClick={() => jump(k)}
								>
									{m ? (
										<Avatar member={m} size="sm" />
									) : (
										<span class="sd-turn-dot" aria-hidden="true" />
									)}
									<span class="sd-turn-name">{label}</span>
									{spent > 0 && (
										<span class={`sd-turn-time${spent > TURN_GUIDE_MS && m ? " sd-over" : ""}`}>
											{clock(spent)}
										</span>
									)}
								</button>
							</li>
						);
					})}
			</ol>
			<div class="sd-rail-foot">
				<button
					type="button"
					class="btn btn-outline"
					onClick={() => go(-1)}
					aria-keyshortcuts="ArrowUp ArrowLeft K PageUp"
				>
					前へ <kbd>↑</kbd>
				</button>
				<button
					type="button"
					class="btn btn-primary"
					onClick={() => go(1)}
					aria-keyshortcuts="ArrowDown ArrowRight J PageDown"
				>
					次へ <kbd>↓</kbd>
				</button>
			</div>
		</nav>
	);

	if (phase === END) {
		return (
			<div class="sd-root">
				{head}
				<section class="sd-summary">
					<table class="sd-table">
						<thead>
							<tr>
								<th scope="col" />
								{FIELDS.map(([, label]) => (
									<th scope="col" key={label}>
										{label}
									</th>
								))}
								<th scope="col" class="sd-num" />
							</tr>
						</thead>
						<tbody>
							{members.map((m) => (
								<tr key={m.userId}>
									<th scope="row">
										<Avatar member={m} size="sm" />
										<span>{m.name}</span>
									</th>
									{absent.has(m.userId) ? (
										<td colSpan={3} class="sd-muted">
											欠席
										</td>
									) : (
										FIELDS.map(([f]) => <td key={f}>{fieldValue(m.userId, f)}</td>)
									)}
									<td class="sd-num">{laps[m.userId] ? clock(laps[m.userId]) : ""}</td>
								</tr>
							))}
						</tbody>
					</table>
					{view.notes.teacher.body && <p class="sd-note">{view.notes.teacher.body}</p>}
					{view.features?.sheet && view.canWrite && (
						<p class="sd-sheet">
							<button type="button" class="btn" disabled={sheet.busy} onClick={toSheet}>
								{sheet.busy ? "管理簿へ入れています…" : "管理簿へ入れる"}
							</button>
							<span role="status">{sheet.text}</span>
						</p>
					)}
				</section>
			</div>
		);
	}

	const tasks = member ? (view.tasks[member.userId] ?? []) : [];
	const aiHint = member ? aiHints[member.userId] : undefined;
	const hint = member
		? aiHint && (aiHint.yesterday || aiHint.today || aiHint.blockers)
			? aiHint
			: suggestion(
					view.trace[member.userId],
					view.tasks[member.userId],
					view.previous[member.userId]
				)
		: null;
	return (
		<div class="sd-root sd-live">
			{head}
			<div class="sd-body">
				{rail}
				<section class="sd-stage" aria-live="polite">
					{member ? (
						<>
							<div class="sd-speaker">
								<Avatar member={member} size="lg" />
								<h2>{member.name}</h2>
								<ul class="sd-tasks">
									{tasks.map((t) => (
										<li key={t.id} data-status={t.status}>
											<span class="sd-ref">{t.ref}</span>
											<span>{t.title}</span>
											<span class="sd-status">{statusWord(t.status)}</span>
										</li>
									))}
								</ul>
							</div>
							<div class="sd-fields" data-turn={member.userId}>
								{FIELDS.map(([f, label]) => (
									<label class="sd-field" key={f} data-field={f}>
										<span class="sd-field-label">{label}</span>
										<textarea
											value={fieldValue(member.userId, f)}
											placeholder={hint?.[f] ?? ""}
											readOnly={!view.canWrite}
											onInput={(e) =>
												edit(member.userId, f, (e.target as HTMLTextAreaElement).value)
											}
											onBlur={() => void save(member.userId)}
										/>
									</label>
								))}
							</div>
						</>
					) : (
						<div class="sd-phase-note">
							<h2>{phase === GENERAL ? "全体の連絡" : "先生の講評"}</h2>
							<textarea
								aria-label={phase === GENERAL ? "全体の連絡" : "先生の講評"}
								value={noteDrafts[phase as NotePhase] ?? view.notes[phase as NotePhase].body}
								readOnly={!view.canWrite}
								onInput={(e) =>
									editNote(phase as NotePhase, (e.target as HTMLTextAreaElement).value)
								}
								onBlur={() => void saveNote(phase as NotePhase)}
							/>
						</div>
					)}
					<p class="sd-caption" hidden={!caption}>
						{caption}
					</p>
				</section>
			</div>
		</div>
	);
}
