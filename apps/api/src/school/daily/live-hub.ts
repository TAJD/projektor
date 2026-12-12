// The live room of one workspace's daily (fork-only), ported from the current board's worker/daily-live.ts
// so the classroom-mic agent (agents/classroom-mic) can switch to Laminar by changing only its origin.
// One room per workspace (the SCHOOL_DAILY_LIVE object); the date is a tag inside it.
// デイリーの画面どうしの中継（ADR 028 改訂 3）。同じ日の /daily を開いている全員へ、
// 進行役の画面が選んだ番・聞こえている言葉（字幕）・記録の更新を WebSocket で流す。
// 字幕は中継するだけで保存しない（ログにも出さない）。番は進行役のソケットの attachment にだけ持つ
// （DO が休んでも消えず、進行役がいなくなれば消える）。記録の正本は従来どおり /api/daily の DO の保存。
//
//
// 教室のマイク（#266）: 教室の PC に常駐するプログラム（agents/classroom-mic、主体 `device:*`）が、人の画面とは
// 別の席（タグ `mic:<date>`）でつながって待つ。進行役が「教室のマイク」で音声入力を始めると（claim の listen）、
// DO がその回の印を教室のマイクへ伝え、教室のマイクは聞き取りを始めて、聞こえた言葉（heard）をその回の進行役の
// 画面へだけ送る。番・欄・整えは進行役の画面が持つ。教室のマイクには記録・番・字幕を一切流さない（読めない主体）。
// 言葉は中継するだけで保存しない。

/** Hibernation の WebSocket のうち、ここで使う部分。 */
export interface LiveSocket {
	send(message: string): void;
	close(code?: number, reason?: string): void;
	serializeAttachment(value: unknown): void;
	deserializeAttachment(): unknown;
}
/** DurableObjectState のうち、ここで使う部分（試験では作り物を渡す）。 */
export interface LiveState {
	acceptWebSocket(ws: LiveSocket, tags: string[]): void;
	getWebSockets(tag?: string): LiveSocket[];
	/** at までに alarm が鳴るようにする（もっと早い alarm があればそのまま。beat ごとに書き込まない）。 */
	ensureAlarm(at: number): void | Promise<void>;
}

interface Seat {
	id: string; // 接続ごとの id（同じ人の 2 つのタブも分ける）
	user: string; // 検証済みの利用者（member:<login>）
	date: string;
	host: boolean;
	beat: number; // 進行役の最後の生存通知
	phase: string | null; // 進行役が選んでいる番
	tab: string; // 進行役・マイク役のタブの印（同じタブがつなぎ直したら、古い席から名乗り直せる）
	listen?: string; // 進行役が教室のマイクで聞き取らせている回の印（自分のマイクのときは無い）
	mic?: boolean; // 教室のマイク（device の主体）の席
	micState?: MicState;
	micSession?: string; // 教室のマイクが今の状態を報告した回の印
	micError?: string;
	terms?: string[]; // 教室のマイクの音声認識に渡す呼び名（聞き取りやすくする語彙。進行役の画面が送る）
}
type MicState = "idle" | "listening" | "reconnecting" | "error";
const MIC_STATES = new Set<MicState>(["idle", "listening", "reconnecting", "error"]);

export const HOST_TIMEOUT_MS = 30_000; // これだけ生存通知が無い進行役は、いないものとして代われる
/** 待機中の教室のマイク（20 秒おきに生存通知）がこれだけ黙っていたら、切れたものとして外す。 */
export const MIC_IDLE_TIMEOUT_MS = 70_000;
const MESSAGE_MAX = 4096;
const SEATS_PER_DATE = 40;
const CAPTION_LINES = 3;
const CAPTION_CHARS = 400;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PHASE = /^[A-Za-z0-9][A-Za-z0-9:-]{0,60}$/; // login members are "gh:<login>"
const TAB = /^[a-z0-9]{8,32}$/;
const DATE_SPAN_MS = 400 * 86_400_000; // 保存期間（180 日）より広く、ありえない日付は閉じる
const RELAY_PER_SECOND = 20; // 進行役から流す字幕・番、マイク役から送る言葉の 1 秒の上限
const HEARD_CHARS = 2000; // マイク役から送る 1 つの区切りの言葉の長さの上限
const ERROR_CODE = /^[a-z_]{1,40}$/;
const DEVICE = "device:"; // 教室のマイクの主体（worker/auth.ts）
const MIC_TAG = "mic:"; // 教室のマイクの接続のタグ（人の画面の日付のタグと分け、記録・字幕を流さない）

const seatOf = (ws: LiveSocket) => ws.deserializeAttachment() as Seat | null;
const clip = (v: unknown, max = CAPTION_CHARS) => (typeof v === "string" ? v.slice(0, max) : "");
const token = (v: unknown) => (typeof v === "string" && TAB.test(v) ? v : "");
const terms = (v: unknown) =>
	Array.isArray(v)
		? v
				.filter((x): x is string => typeof x === "string")
				.map((x) => x.trim().slice(0, 40))
				.filter(Boolean)
				.slice(0, 30)
		: [];

export class DailyLiveHub {
	constructor(
		private state: LiveState,
		private now: () => number = Date.now,
		private newId: () => string = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16)
	) {}

	/** Worker が認証・Origin・日付を確かめた後の Upgrade 要求を受ける。 */
	accept(request: Request): Response {
		const user = request.headers.get("x-verified-user-id");
		const date = new URL(request.url).searchParams.get("date") ?? "";
		if (!user) return Response.json({ error: "sign_in_required" }, { status: 401 });
		if (
			!DATE.test(date) ||
			!(Math.abs(Date.parse(date + "T00:00:00Z") - this.now()) <= DATE_SPAN_MS)
		)
			return Response.json({ error: "invalid_date" }, { status: 400 });
		// 教室のマイクは今日（前後 1 日）だけにつなげる（漏れても多くの席を作れない）。
		if (
			user.startsWith(DEVICE) &&
			!(Math.abs(Date.parse(date + "T00:00:00Z") - this.now()) <= 2 * 86_400_000)
		)
			return Response.json({ error: "invalid_date" }, { status: 400 });
		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
			return Response.json({ error: "upgrade_required" }, { status: 426 });
		if (!user.startsWith(DEVICE) && this.state.getWebSockets(date).length >= SEATS_PER_DATE)
			return Response.json({ error: "too_many_viewers" }, { status: 429 });
		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		this.join(server as unknown as LiveSocket, user, date);
		return new Response(null, { status: 101, webSocket: client });
	}

	/** 接続を受け入れ、今の進行役と番を伝える（試験からも呼ぶ）。 */
	join(ws: LiveSocket, user: string, date: string) {
		if (user.startsWith(DEVICE)) return this.joinMic(ws, user, date);
		const seat: Seat = {
			id: this.newId(),
			user,
			date,
			host: false,
			beat: 0,
			phase: null,
			tab: "",
		};
		this.pruneMic(date);
		this.state.acceptWebSocket(ws, [date]);
		ws.serializeAttachment(seat);
		this.send(ws, {
			t: "hello",
			you: seat.id,
			host: this.hostView(date),
			mic: this.micView(date),
		});
	}

	/** 教室のマイクの接続。日ごとに 1 つ。つなぎ直したら古い接続を閉じる。人の画面のタグには入れない。 */
	private joinMic(ws: LiveSocket, user: string, date: string) {
		for (const old of this.state.getWebSockets(MIC_TAG + date)) {
			const s = seatOf(old);
			if (s) {
				s.mic = false;
				old.serializeAttachment(s);
			}
			try {
				old.close(1000, "replaced");
			} catch {
				/* 閉じ済み */
			}
		}
		const seat: Seat = {
			id: this.newId(),
			user,
			date,
			host: false,
			beat: this.now(),
			phase: null,
			tab: "",
			mic: true,
			micState: "idle",
		};
		this.state.acceptWebSocket(ws, [MIC_TAG + date]);
		ws.serializeAttachment(seat);
		this.send(ws, { t: "hello", you: seat.id, ...this.listening(date) });
		this.broadcast(date, { t: "mic", mic: this.micView(date) });
	}

	message(ws: LiveSocket, raw: string | ArrayBuffer) {
		const seat = seatOf(ws);
		if (!seat || typeof raw !== "string" || raw.length > MESSAGE_MAX) return;
		let m: Record<string, unknown>;
		try {
			m = JSON.parse(raw);
		} catch {
			return;
		}
		if (!m || typeof m !== "object") return;
		const now = this.now();
		if (seat.user.startsWith(DEVICE)) return this.micMessage(ws, seat, m, now);
		switch (m.t) {
			case "claim": {
				// 進行役は 1 日に 1 画面。いる間は譲らない（見ている人が番や欄を動かして発表を崩さないため）。
				// ただし同じ人の同じタブがつなぎ直した（古い接続の close がまだ届かない）ときは、古い席から名乗り直せる。
				const tab = token(m.tab);
				const listened = this.listening(seat.date).session;
				const current = this.liveHost(seat.date);
				const prior = current && seatOf(current);
				if (current && current !== ws) {
					if (!tab || prior?.user !== seat.user || prior?.tab !== tab) {
						this.send(ws, { t: "denied", host: this.hostView(seat.date) });
						return;
					}
					prior.host = false;
					current.serializeAttachment(prior);
				}
				this.dropStale(seat.date);
				if (this.pruneMic(seat.date))
					this.broadcast(seat.date, { t: "mic", mic: this.micView(seat.date) });
				seat.host = true;
				seat.beat = now;
				seat.tab = tab;
				seat.phase = this.phase(m.phase) ?? prior?.phase ?? seat.phase;
				// 教室のマイクで聞き取らせる回の印。名乗り直しでも同じ印を送れば、教室のマイクは聞き取りを続ける。
				seat.listen = token(m.listen) || undefined;
				seat.terms = seat.listen ? terms(m.terms) : undefined;
				ws.serializeAttachment(seat);
				void this.state.ensureAlarm(now + HOST_TIMEOUT_MS + 1000);
				this.broadcast(seat.date, {
					t: "host",
					host: this.hostView(seat.date),
				});
				if (listened || seat.listen)
					this.toMic(seat.date, { t: "listen", ...this.listening(seat.date) });
				return;
			}
			case "release": {
				if (!seat.host) return;
				const listen = seat.listen;
				seat.host = false;
				seat.phase = null;
				seat.listen = undefined;
				ws.serializeAttachment(seat);
				this.broadcast(seat.date, { t: "host", host: null });
				// 止めたのが分かっているので、教室のマイクはすぐ止める（切れたときは少し待ってから止める）。
				if (listen) this.toMic(seat.date, { t: "listen", session: null, ended: true });
				return;
			}
			case "beat": {
				if (!seat.host) return;
				seat.beat = now;
				ws.serializeAttachment(seat);
				void this.state.ensureAlarm(now + HOST_TIMEOUT_MS + 1000);
				return;
			}
			case "phase": {
				const phase = this.phase(m.phase);
				if (!seat.host || !phase || this.flooded(ws, now)) return;
				seat.phase = phase;
				seat.beat = now;
				ws.serializeAttachment(seat);
				this.broadcast(seat.date, { t: "phase", phase }, ws);
				return;
			}
			case "caption": {
				// 字幕は保存しない。進行役から同じ日の他の画面へ流すだけ。
				const phase = this.phase(m.phase);
				if (!seat.host || !phase || this.flooded(ws, now)) return;
				const lines = Array.isArray(m.lines)
					? m.lines.slice(-CAPTION_LINES).map((v) => clip(v))
					: [];
				this.broadcast(seat.date, { t: "caption", phase, lines, partial: clip(m.partial) }, ws);
				return;
			}
		}
	}

	/** 教室のマイクから届くもの。状態・聞こえた言葉・生存通知だけ。 */
	private micMessage(ws: LiveSocket, seat: Seat, m: Record<string, unknown>, now: number) {
		if (!seat.mic) return;
		switch (m.t) {
			case "beat": {
				seat.beat = now;
				ws.serializeAttachment(seat);
				if (this.micBusy(seat)) void this.state.ensureAlarm(now + HOST_TIMEOUT_MS + 1000);
				// 返事をする。回線が黙って切れたことに、教室のマイクの側が気づけるように（返事が途絶えたらつなぎ直す）。
				this.send(ws, { t: "ack" });
				return;
			}
			case "mic-state": {
				const state = m.state as MicState;
				if (!MIC_STATES.has(state) || this.flooded(ws, now)) return;
				seat.micState = state;
				seat.micSession = token(m.session) || undefined;
				seat.micError =
					(state === "error" || state === "idle" || state === "reconnecting") &&
					typeof m.error === "string" &&
					ERROR_CODE.test(m.error)
						? m.error
						: state === "error"
							? "unknown"
							: undefined;
				seat.beat = now;
				ws.serializeAttachment(seat);
				if (this.micBusy(seat)) void this.state.ensureAlarm(now + HOST_TIMEOUT_MS + 1000);
				this.broadcast(seat.date, { t: "mic", mic: this.micView(seat.date) });
				return;
			}
			case "heard": {
				// 聞こえた言葉。保存せず、その回を聞き取らせている進行役の画面へだけ送る。
				const session = token(m.session);
				if (!session || this.flooded(ws, now)) return;
				if (m.kind !== "partial" && m.kind !== "commit") return;
				const host = this.liveHost(seat.date);
				const hostSeat = host && seatOf(host);
				if (!host || hostSeat?.listen !== session) return;
				seat.beat = now;
				ws.serializeAttachment(seat);
				// 言葉を受け取っている進行役は生きている（裏のタブで timer が間引かれても外さない）。
				hostSeat.beat = now;
				host.serializeAttachment(hostSeat);
				this.send(host, {
					t: "heard",
					kind: m.kind,
					text: clip(m.text, HEARD_CHARS),
					session,
				});
				return;
			}
		}
	}

	close(ws: LiveSocket) {
		const seat = seatOf(ws);
		try {
			ws.close(1000, "bye");
		} catch {
			/* 閉じ済み */
		}
		if (seat?.host) {
			seat.host = false;
			ws.serializeAttachment(seat);
			this.broadcast(seat.date, { t: "host", host: null }, ws);
			if (seat.listen) this.toMic(seat.date, { t: "listen", ...this.listening(seat.date) });
		}
		if (seat?.mic) {
			seat.mic = false;
			ws.serializeAttachment(seat);
			this.broadcast(seat.date, { t: "mic", mic: this.micView(seat.date) });
		}
	}

	/** 生存通知が途絶えた進行役を外し、他の画面に「代われる」ことを伝える。次に鳴らす時刻を返す（無ければ 0）。 */
	alarm() {
		const dates = new Set<string>();
		let next = 0;
		const mics = new Set<string>();
		for (const ws of this.state.getWebSockets()) {
			const seat = seatOf(ws);
			if (seat?.mic && this.micBusy(seat)) {
				// 聞き取り中のマイク役の生存通知が途絶えた: いないものとして進行役に知らせる。
				if (this.stale(seat)) {
					Object.assign(seat, { mic: false, micState: undefined });
					ws.serializeAttachment(seat);
					mics.add(seat.date);
					// 閉じて、教室の PC につなぎ直させる（席を外しただけだと、生きている接続がその日は戻れない）。
					try {
						ws.close(4000, "stale");
					} catch {
						/* 閉じ済み */
					}
				} else {
					const at = seat.beat + HOST_TIMEOUT_MS + 1000;
					next = next ? Math.min(next, at) : at;
				}
				continue;
			}
			if (!seat?.host) continue;
			if (this.stale(seat)) dates.add(seat.date);
			else {
				const at = seat.beat + HOST_TIMEOUT_MS + 1000;
				next = next ? Math.min(next, at) : at;
			}
		}
		for (const date of dates) {
			this.dropStale(date);
			this.broadcast(date, { t: "host", host: this.hostView(date) });
			this.toMic(date, { t: "listen", ...this.listening(date) });
		}
		for (const date of mics) this.broadcast(date, { t: "mic", mic: this.micView(date) });
		return next;
	}

	/** 記録の保存が済んだことを、その日を開いている画面へ知らせる（date が null なら全員）。 */
	notify(date: string | null, payload: Record<string, unknown>) {
		if (date) this.broadcast(date, { ...payload, date });
		else
			for (const ws of this.state.getWebSockets())
				if (!seatOf(ws)?.user.startsWith(DEVICE)) this.send(ws, payload);
	}

	// 送信の回数はメモリーだけで数える（休んだら数え直してよい。attachment に毎回書かない）。
	private counts = new WeakMap<LiveSocket, { second: number; n: number }>();
	private flooded(ws: LiveSocket, now: number) {
		const second = Math.floor(now / 1000);
		const c = this.counts.get(ws);
		if (!c || c.second !== second) {
			this.counts.set(ws, { second, n: 1 });
			return false;
		}
		return ++c.n > RELAY_PER_SECOND;
	}
	private phase(v: unknown) {
		return typeof v === "string" && PHASE.test(v) ? v : null;
	}
	private stale(seat: Seat) {
		return this.now() - seat.beat > HOST_TIMEOUT_MS;
	}
	private liveHost(date: string) {
		return (
			this.state.getWebSockets(date).find((ws) => {
				const s = seatOf(ws);
				return s?.host && !this.stale(s);
			}) ?? null
		);
	}
	private dropStale(date: string) {
		for (const ws of this.state.getWebSockets(date)) {
			const s = seatOf(ws);
			if (s?.host && this.stale(s)) {
				s.host = false;
				s.phase = null;
				ws.serializeAttachment(s);
			}
		}
	}
	private hostView(date: string) {
		const ws = this.liveHost(date);
		const s = ws && seatOf(ws);
		return s
			? {
					id: s.id,
					user: s.user,
					phase: s.phase,
					...(s.listen ? { listen: s.listen } : {}),
				}
			: null;
	}
	/** 聞き取り中・つなぎ直し中（生存通知を 10 秒おきに送り、30 秒途絶えたら外す）。 */
	private micBusy(seat: Seat) {
		return seat.micState === "listening" || seat.micState === "reconnecting";
	}
	private liveMic(date: string) {
		return (
			this.state.getWebSockets(MIC_TAG + date).find((ws) => {
				const s = seatOf(ws);
				return s?.mic && this.now() - s.beat <= MIC_IDLE_TIMEOUT_MS;
			}) ?? null
		);
	}
	/**
	 * 待機中のまま黙っている教室のマイクを外す（回線が黙って切れ、close が届かない）。人の画面がつないだとき・
	 * 進行役が名乗ったときに確かめる（待機中のために alarm を鳴らし続けない）。外したら true。
	 */
	private pruneMic(date: string) {
		let pruned = false;
		for (const ws of this.state.getWebSockets(MIC_TAG + date)) {
			const s = seatOf(ws);
			if (!s?.mic || this.now() - s.beat <= MIC_IDLE_TIMEOUT_MS) continue;
			s.mic = false;
			ws.serializeAttachment(s);
			pruned = true;
			try {
				ws.close(4000, "stale");
			} catch {
				/* 閉じ済み */
			}
		}
		return pruned;
	}
	/** 今の進行役が教室のマイクで聞き取らせている回の印と語彙（無ければ session: null）。 */
	private listening(date: string) {
		const ws = this.liveHost(date);
		const s = ws && seatOf(ws);
		return s?.listen ? { session: s.listen, terms: s.terms ?? [] } : { session: null };
	}
	private micView(date: string) {
		const ws = this.liveMic(date);
		const s = ws && seatOf(ws);
		return s
			? {
					state: s.micState ?? "idle",
					...(s.micSession ? { session: s.micSession } : {}),
					...(s.micError ? { error: s.micError } : {}),
				}
			: null;
	}
	private toMic(date: string, payload: unknown) {
		const ws = this.liveMic(date);
		if (ws) this.send(ws, payload);
	}
	private broadcast(date: string, payload: unknown, except?: LiveSocket) {
		for (const ws of this.state.getWebSockets(date)) if (ws !== except) this.send(ws, payload);
	}
	private send(ws: LiveSocket, payload: unknown) {
		try {
			ws.send(JSON.stringify(payload));
		} catch {
			/* 切れたソケットは close で片付く */
		}
	}
}
