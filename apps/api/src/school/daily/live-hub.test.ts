// Ported from the current board's tests/daily-live.test.ts (made-up people only).

import assert from "node:assert/strict";
import { it as test } from "vitest";
import {
	DailyLiveHub,
	HOST_TIMEOUT_MS,
	type LiveSocket,
	type LiveState,
	MIC_IDLE_TIMEOUT_MS,
} from "./live-hub";

// 同じ日の画面どうしの中継（ADR 028 改訂 3）が今後も守る契約:
// 進行役は 1 日に 1 画面・番と字幕は進行役だけが流せる・字幕は保存しない・
// 進行役が切れたり生存通知が途絶えたら代われる・会員の同じ origin からだけつなげる。

class FakeSocket implements LiveSocket {
	inbox: Record<string, unknown>[] = [];
	attachment: unknown = null;
	closed = false;
	send(m: string) {
		this.inbox.push(JSON.parse(m));
	}
	close() {
		this.closed = true;
	}
	serializeAttachment(v: unknown) {
		this.attachment = structuredClone(v);
	}
	deserializeAttachment() {
		return structuredClone(this.attachment);
	}
	last(t?: string) {
		return [...this.inbox].reverse().find((m) => !t || m.t === t);
	}
}
class FakeState implements LiveState {
	sockets: { ws: FakeSocket; tags: string[] }[] = [];
	alarmAt = 0;
	acceptWebSocket(ws: LiveSocket, tags: string[]) {
		this.sockets.push({ ws: ws as FakeSocket, tags });
	}
	getWebSockets(tag?: string) {
		return this.sockets
			.filter((s) => !s.ws.closed && (!tag || s.tags.includes(tag)))
			.map((s) => s.ws);
	}
	ensureAlarm(at: number) {
		if (!this.alarmAt || this.alarmAt > at) this.alarmAt = at;
	}
}
function hub() {
	let now = Date.parse("2026-12-03T00:30:00Z");
	let n = 0;
	const state = new FakeState();
	const h = new DailyLiveHub(
		state,
		() => now,
		() => "c" + ++n
	);
	const join = (user: string, date = "2026-12-03") => {
		const ws = new FakeSocket();
		h.join(ws, user, date);
		return ws;
	};
	const say = (ws: FakeSocket, m: unknown) => h.message(ws, JSON.stringify(m));
	return {
		h,
		state,
		join,
		say,
		tick: (ms: number) => (now += ms),
	};
}

test("進行役は 1 日に 1 画面。番と字幕は進行役だけが同じ日の他の画面へ流せる", () => {
	const { join, say } = hub();
	const a = join("member:alice");
	const b = join("member:bob");
	const other = join("member:bob", "2026-12-02");
	assert.deepEqual(a.last("hello"), {
		t: "hello",
		you: "c1",
		host: null,
		mic: null,
	});

	say(a, { t: "claim", phase: "alice" });
	assert.deepEqual(b.last("host"), {
		t: "host",
		host: { id: "c1", user: "member:alice", phase: "alice" },
	});
	assert.equal(other.last("host"), undefined, "別の日の画面には届かない");

	// 見ている画面は進行役を奪えず、番も字幕も流せない。
	say(b, { t: "claim", phase: "bob" });
	assert.equal(b.last()?.t, "denied");
	const before = a.inbox.length;
	say(b, { t: "phase", phase: "bob" });
	say(b, { t: "caption", phase: "bob", lines: ["x"], partial: "" });
	assert.equal(a.inbox.length, before);

	say(a, { t: "phase", phase: "bob" });
	assert.deepEqual(b.last(), { t: "phase", phase: "bob" });
	assert.equal(a.last()?.t, "host", "自分の送った番は自分へ返さない");
	const late = join("member:bob");
	assert.equal(
		(late.last("hello")!.host as { phase: string }).phase,
		"bob",
		"後から開いた画面にも今の番を伝える"
	);

	say(a, {
		t: "caption",
		phase: "bob",
		lines: ["1", "2", "3", "4", "x".repeat(1000)],
		partial: "話している途中",
	});
	const c = b.last("caption") as { lines: string[]; partial: string };
	assert.deepEqual(c.lines.slice(0, 2), ["3", "4"]);
	assert.equal(c.lines[2].length, 400);
	assert.equal(c.partial, "話している途中");
	// 字幕はどこにも持たない（ソケットの attachment にも残さない）。
	assert.ok(!JSON.stringify(a.attachment).includes("話している途中"));
	assert.equal(other.last("caption"), undefined);

	// 不正な番の名前・長すぎる・JSON でないものは流さない。
	const n = b.inbox.length;
	say(a, { t: "phase", phase: "../x" });
	say(a, { t: "caption", phase: "bob", lines: ["y".repeat(5000)] });
	say(a, "not json");
	assert.equal(b.inbox.length, n);
});

test("進行役が止める・切れる・生存通知が途絶えると、他の画面が代われる", () => {
	const { h, state, join, say, tick } = hub();
	const a = join("member:alice");
	const b = join("member:bob");
	say(a, { t: "claim", phase: "general" });
	say(a, { t: "release" });
	assert.deepEqual(b.last(), { t: "host", host: null });
	say(b, { t: "claim", phase: "general" });
	assert.equal((a.last("host")!.host as { user: string }).user, "member:bob");

	// 切れたら、残った画面へ「いない」を知らせる。
	b.closed = true;
	h.close(b);
	assert.deepEqual(a.last(), { t: "host", host: null });

	// 生存通知が途絶えた進行役は、時間切れで代われる（alarm でも知らせる）。
	say(a, { t: "claim", phase: "alice" });
	const c = join("member:bob");
	tick(HOST_TIMEOUT_MS / 2);
	say(a, { t: "beat" });
	tick(HOST_TIMEOUT_MS / 2 + 1);
	say(c, { t: "claim" });
	assert.equal(c.last()?.t, "denied", "通知が続いていれば譲らない");
	assert.ok(state.alarmAt > 0);
	tick(HOST_TIMEOUT_MS);
	state.alarmAt = 0; // 鳴った alarm は消える
	h.alarm();
	assert.deepEqual(c.last(), { t: "host", host: null });
	say(c, { t: "claim", phase: "bob" });
	assert.equal(
		(a.last("host")!.host as { user: string }).user,
		"member:bob",
		"時間切れの進行役の画面にも、代わったことが届く"
	);
	say(a, { t: "phase", phase: "general" });
	assert.notDeepEqual(c.last(), { t: "phase", phase: "general" });
});

test("同じタブのつなぎ直しは古い席から名乗り直せる。別のタブ・別の人は断る", () => {
	const { join, say } = hub();
	const old = join("member:alice");
	say(old, { t: "claim", phase: "bob", tab: "tab00001" });
	const viewer = join("member:bob");
	// 古い接続の close が DO に届く前に、同じタブが新しい接続で名乗る。
	const again = join("member:alice");
	say(again, { t: "claim", tab: "tab00002" });
	assert.equal(again.last()?.t, "denied", "別のタブは断る");
	const thief = join("member:bob");
	say(thief, { t: "claim", tab: "tab00001" });
	assert.equal(thief.last()?.t, "denied", "別の人は同じ印でも断る");
	say(again, { t: "claim", tab: "tab00001" });
	assert.deepEqual(viewer.last(), {
		t: "host",
		host: { id: again.last("hello")!.you, user: "member:alice", phase: "bob" },
	});
	// 古い席はもう進行役ではない（番も字幕も流せない）。
	const n = viewer.inbox.length;
	say(old, { t: "phase", phase: "carol" });
	assert.equal(viewer.inbox.length, n);
});

test("alarm は一番早い進行役の期限に合わせ、別の日の生存通知で先へ延ばさない。流す回数と日付の範囲を絞る", () => {
	const { h, state, join, say, tick } = hub();
	const a = join("member:alice", "2026-12-03");
	const b = join("member:bob", "2026-12-02");
	const watcher = join("member:carol", "2026-12-02");
	say(a, { t: "claim" });
	say(b, { t: "claim" });
	const first = state.alarmAt;
	tick(10_000);
	say(a, { t: "beat" }); // b は通知が途絶えた
	assert.equal(state.alarmAt, first, "早い alarm を後ろへずらさない");
	tick(HOST_TIMEOUT_MS);
	state.alarmAt = 0;
	const next = h.alarm();
	assert.deepEqual(watcher.last(), { t: "host", host: null });
	assert.ok(next > 0, "残った進行役のために鳴らし直す");

	const viewer = join("member:carol", "2026-12-03");
	for (let i = 0; i < 30; i++)
		say(a, { t: "caption", phase: "alice", lines: [String(i)], partial: "" });
	assert.equal(viewer.inbox.filter((m) => m.t === "caption").length, 20, "1 秒に 20 回まで");

	const far = (date: string) =>
		h.accept(
			new Request("https://x/api/daily/live?date=" + date, {
				headers: { "x-verified-user-id": "member:alice", Upgrade: "websocket" },
			})
		).status;
	assert.equal(far("9999-12-31"), 400);
	assert.equal(far("2026-13-45"), 400);
});

test("記録の保存は、その日を開いている画面へ知らせる（並び・第一責任は全員へ）", () => {
	const { h, join } = hub();
	const a = join("member:alice");
	const old = join("member:bob", "2026-12-01");
	h.notify("2026-12-03", { t: "entry", login: "alice", entry: { rev: 2 } });
	assert.deepEqual(a.last(), {
		t: "entry",
		login: "alice",
		entry: { rev: 2 },
		date: "2026-12-03",
	});
	assert.equal(old.last("entry"), undefined);
	h.notify(null, { t: "changed" });
	assert.deepEqual(old.last(), { t: "changed" });
});

// 教室のマイク（#266）が今後も守る契約: 教室のマイクは人の画面とは別の席で、記録・番・字幕を受け取らない。
// 進行役が教室のマイクで始めた回の間だけ、その回の印と語彙を受け取り、聞こえた言葉はその回の進行役の画面へだけ届く。
// 人の画面は教室のマイクを名乗れない。止めたら・切れたら・途絶えたら知らせる。
test("教室のマイク: 進行役が始めた回の間だけ聞き取らせ、聞こえた言葉はその進行役の画面へだけ届く", () => {
	const { h, state, join, say, tick } = hub();
	const host = join("member:alice");
	const viewer = join("member:bob");
	const mic = join("device:classroom-mic");
	assert.deepEqual(mic.last("hello"), { t: "hello", you: "c3", session: null });
	assert.deepEqual(host.last(), { t: "mic", mic: { state: "idle" } });

	// 自分のマイクで始めた進行役は、教室のマイクを動かさない。
	say(host, { t: "claim", phase: "alice", tab: "tab00001" });
	assert.equal(mic.last("listen"), undefined);
	say(host, { t: "release" });
	say(host, {
		t: "claim",
		phase: "alice",
		tab: "tab00001",
		listen: "sess0001",
		terms: ["アリス", 3, "x".repeat(99)],
	});
	assert.deepEqual(mic.last(), {
		t: "listen",
		session: "sess0001",
		terms: ["アリス", "x".repeat(40)],
	});
	assert.equal((viewer.last("host")!.host as { listen?: string }).listen, "sess0001");

	say(mic, { t: "mic-state", state: "listening", session: "sess0001" });
	assert.deepEqual(viewer.last(), {
		t: "mic",
		mic: { state: "listening", session: "sess0001" },
	});
	say(mic, {
		t: "heard",
		kind: "partial",
		text: "昨日は",
		session: "sess0001",
	});
	say(mic, {
		t: "heard",
		kind: "commit",
		text: "昨日は企画",
		session: "sess0001",
	});
	say(mic, { t: "heard", kind: "commit", text: "古い回", session: "sess9999" });
	const heard = host.inbox.filter((m) => m.t === "heard");
	assert.deepEqual(heard, [
		{ t: "heard", kind: "partial", text: "昨日は", session: "sess0001" },
		{ t: "heard", kind: "commit", text: "昨日は企画", session: "sess0001" },
	]);
	assert.equal(viewer.last("heard"), undefined, "見ている画面には直接届かない");
	// 言葉を受け取っている進行役は、自分の生存通知が間引かれても外れない。
	tick(HOST_TIMEOUT_MS - 1000);
	say(mic, { t: "heard", kind: "partial", text: "…", session: "sess0001" });
	tick(HOST_TIMEOUT_MS - 1000);
	state.alarmAt = 0;
	h.alarm();
	assert.equal((viewer.last("host")!.host as { listen?: string } | null)?.listen, "sess0001");
	// 聞こえた言葉はどこにも持たない。
	assert.ok(!JSON.stringify(mic.attachment).includes("昨日は"));
	assert.ok(!JSON.stringify(host.attachment).includes("昨日は"));

	// 教室のマイクには記録・番・字幕を流さない。
	const n = mic.inbox.length;
	say(host, { t: "phase", phase: "bob" });
	say(host, { t: "caption", phase: "bob", lines: ["秘密"], partial: "" });
	h.notify("2026-12-03", { t: "entry", login: "alice", entry: { rev: 2 } });
	h.notify(null, { t: "changed" });
	assert.equal(mic.inbox.length, n);

	// 人の画面は教室のマイクを名乗れない。教室のマイクは進行役になれない。
	const before = host.inbox.length;
	say(viewer, { t: "heard", kind: "commit", text: "偽", session: "sess0001" });
	say(viewer, { t: "mic-state", state: "error" });
	assert.equal(host.inbox.length, before);
	say(mic, { t: "claim", phase: "carol" });
	say(mic, { t: "phase", phase: "carol" });
	assert.equal(viewer.last("phase")?.phase, "bob");

	// 止めたら、すぐ止めるよう伝える。切れたときは止めたとは言わない（つなぎ直しを待つ）。
	say(host, { t: "release" });
	assert.deepEqual(mic.last(), { t: "listen", session: null, ended: true });
	say(host, { t: "claim", tab: "tab00001", listen: "sess0002" });
	host.closed = true;
	h.close(host);
	assert.deepEqual(mic.last(), { t: "listen", session: null });

	// 聞き取り中に生存通知が途絶えたら、いないものとして知らせる。
	say(mic, { t: "mic-state", state: "listening", session: "sess0002" });
	tick(HOST_TIMEOUT_MS + 1);
	state.alarmAt = 0;
	h.alarm();
	assert.deepEqual(viewer.last(), { t: "mic", mic: null });
	assert.equal(mic.closed, true, "途絶えた接続は閉じて、つなぎ直させる");
});

test("教室のマイク: 生存通知に返事をし、つなぎ直し中も聞き取り中と同じく見張る。黙った待機中の接続は外す", () => {
	const { h, state, join, say, tick } = hub();
	const viewer = join("member:bob");
	const mic = join("device:classroom-mic");
	// 返事が途絶えたら、教室のマイクは自分でつなぎ直す（回線が黙って切れたことに気づく）。
	say(mic, { t: "beat" });
	assert.deepEqual(mic.last(), { t: "ack" });

	const host = join("member:alice");
	say(host, { t: "claim", tab: "tab00001", listen: "sess0001" });
	say(mic, {
		t: "mic-state",
		state: "reconnecting",
		session: "sess0001",
		error: "recognizer_closed",
	});
	assert.deepEqual(viewer.last(), {
		t: "mic",
		mic: {
			state: "reconnecting",
			session: "sess0001",
			error: "recognizer_closed",
		},
	});
	// つなぎ直し中に生存通知が途絶えたら、聞き取り中と同じく外す。
	tick(HOST_TIMEOUT_MS + 1);
	say(host, { t: "beat" });
	state.alarmAt = 0;
	h.alarm();
	assert.equal(mic.closed, true);
	assert.deepEqual(viewer.last("mic"), { t: "mic", mic: null });

	// 待機中のまま黙っている接続（close が届かない切れ方）は、つないだ画面に「つながっていない」と見せて外す。
	const idle = join("device:classroom-mic");
	tick(MIC_IDLE_TIMEOUT_MS + 1);
	const late = join("member:carol");
	assert.equal((late.last("hello") as { mic: unknown }).mic, null);
	assert.equal(idle.closed, true);
});

test("教室のマイクはつなぎ直すと古い接続を閉じ、今日の前後だけにつなげる", () => {
	const { h, join } = hub();
	const viewer = join("member:bob");
	const old = join("device:classroom-mic");
	const again = join("device:classroom-mic");
	assert.equal(old.closed, true);
	assert.equal(again.closed, false);
	h.close(old);
	assert.deepEqual(viewer.last(), { t: "mic", mic: { state: "idle" } });
	const at = (date: string) =>
		h.accept(
			new Request("https://x/api/daily/live?date=" + date, {
				headers: {
					"x-verified-user-id": "device:classroom-mic",
					Upgrade: "websocket",
				},
			})
		).status;
	assert.equal(at("2026-11-20"), 400);
});
