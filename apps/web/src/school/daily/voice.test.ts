import { describe, expect, it, vi } from "vitest";
import { RECONNECT_DELAYS_MS, startVoice, type VoiceState, voiceUrl } from "./voice";

class FakeWs extends EventTarget {
	readyState = 0;
	sent: string[] = [];
	constructor(public url: string) {
		super();
	}
	send(d: string) {
		this.sent.push(d);
	}
	close() {
		this.readyState = 3;
	}
	open() {
		this.readyState = 1;
		this.dispatchEvent(new Event("open"));
	}
	say(m: object) {
		this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(m) }));
	}
	drop() {
		this.readyState = 3;
		this.dispatchEvent(new Event("close"));
	}
}

function harness() {
	const sockets: FakeWs[] = [];
	const timers: (() => void)[] = [];
	let chunk: (pcm: ArrayBuffer) => void = () => {};
	const states: VoiceState[] = [];
	const partial: string[] = [];
	const committed: string[] = [];
	const track = { stop: vi.fn() };
	const handle = startVoice({
		workspaceSlug: "ws",
		keyterms: ["アオイ"],
		onPartial: (t) => partial.push(t),
		onCommitted: (t) => committed.push(t),
		onState: (s) => states.push(s),
		deps: {
			getMic: async () => ({ getTracks: () => [track] }) as unknown as MediaStream,
			startAudio: async (_s, onChunk) => {
				chunk = onChunk;
				return () => {};
			},
			openSocket: (url) => {
				const ws = new FakeWs(url);
				sockets.push(ws);
				return ws as unknown as WebSocket;
			},
			setTimer: (fn) => timers.push(fn),
		},
	});
	return {
		sockets,
		timers,
		states,
		partial,
		committed,
		track,
		handle,
		chunk: (b: ArrayBuffer) => chunk(b),
	};
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("daily voice", () => {
	it("points at the same-origin relay with the workspace and key terms", () => {
		const u = new URL(voiceUrl("https://laminar.example", "ws", ["アオイ", "ハルト"]));
		expect(u.protocol).toBe("wss:");
		expect(u.pathname).toBe("/api/school/daily/voice");
		expect(u.searchParams.get("workspace")).toBe("ws");
		expect(u.searchParams.getAll("keyterms")).toEqual(["アオイ", "ハルト"]);
	});

	it("streams audio once open and hands back partial and committed text", async () => {
		const h = harness();
		await tick();
		const ws = h.sockets[0];
		h.chunk(new Int16Array([1, 2]).buffer);
		expect(ws.sent).toHaveLength(0);
		ws.open();
		h.chunk(new Int16Array([1, 2]).buffer);
		expect(JSON.parse(ws.sent[0]).message_type).toBe("input_audio_chunk");
		ws.say({ message_type: "partial_transcript", text: "昨日は" });
		ws.say({ message_type: "committed_transcript", text: "昨日は一覧を作りました" });
		expect(h.partial).toEqual(["昨日は"]);
		expect(h.committed).toEqual(["昨日は一覧を作りました"]);
		expect(h.states).toEqual(["connecting", "listening"]);
	});

	it("reconnects on its own when the connection drops, and gives up after a while", async () => {
		const h = harness();
		await tick();
		h.sockets[0].open();
		h.sockets[0].drop();
		expect(h.states.at(-1)).toBe("reconnecting");
		h.timers.shift()?.();
		expect(h.sockets).toHaveLength(2);
		h.sockets[1].open();
		expect(h.states.at(-1)).toBe("listening");
		for (let i = 0; i <= RECONNECT_DELAYS_MS.length; i++) {
			h.sockets.at(-1)?.drop();
			h.timers.shift()?.();
		}
		expect(h.states.at(-1)).toBe("failed");
	});

	it("stops the microphone and stays quiet after stop", async () => {
		const h = harness();
		await tick();
		h.sockets[0].open();
		h.handle.stop();
		h.sockets[0].say({ message_type: "committed_transcript", text: "x" });
		h.sockets[0].drop();
		expect(h.committed).toEqual([]);
		expect(h.track.stop).toHaveBeenCalled();
		expect(h.states.at(-1)).toBe("stopped");
	});
});
