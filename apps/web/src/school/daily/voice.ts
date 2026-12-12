// The daily's microphone (fork-only): open the mic, stream 16 kHz PCM to the Worker's relay
// (/api/school/daily/voice, same origin), and hand back partial and committed transcripts.
// A dropped connection is reopened on its own while the daily is running, so nobody has to
// press anything mid-presentation.

export type VoiceState = "connecting" | "listening" | "reconnecting" | "stopped" | "failed";

export interface VoiceOptions {
	workspaceSlug?: string;
	keyterms: string[];
	onPartial: (text: string) => void;
	onCommitted: (text: string) => void;
	onState: (state: VoiceState) => void;
	/** Injected in tests. */
	deps?: Partial<VoiceDeps>;
}

export interface VoiceDeps {
	getMic: () => Promise<MediaStream>;
	openSocket: (url: string) => WebSocket;
	startAudio: (stream: MediaStream, onChunk: (pcm: ArrayBuffer) => void) => Promise<() => void>;
	setTimer: (fn: () => void, ms: number) => unknown;
}

/** Waits before reconnecting: quick at first, then slower; gives up after this many in a row. */
export const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 15000];

export function voiceUrl(
	origin: string,
	workspaceSlug: string | undefined,
	keyterms: string[]
): string {
	const u = new URL("/api/school/daily/voice", origin.replace(/^http/, "ws"));
	if (workspaceSlug) u.searchParams.set("workspace", workspaceSlug);
	for (const t of keyterms) u.searchParams.append("keyterms", t);
	return u.toString();
}

function base64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let s = "";
	for (let i = 0; i < bytes.length; i += 0x8000)
		s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(s);
}

const defaultDeps: VoiceDeps = {
	getMic: () =>
		navigator.mediaDevices.getUserMedia({
			audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
		}),
	openSocket: (url) => new WebSocket(url),
	startAudio: async (stream, onChunk) => {
		const ctx = new AudioContext({ sampleRate: 16000 });
		await ctx.audioWorklet.addModule("/school/daily-pcm-worklet.js");
		const source = ctx.createMediaStreamSource(stream);
		const node = new AudioWorkletNode(ctx, "pcm16-chunker");
		node.port.onmessage = (e) => onChunk(e.data as ArrayBuffer);
		source.connect(node);
		await ctx.resume();
		return () => {
			source.disconnect();
			void ctx.close();
		};
	},
	setTimer: (fn, ms) => setTimeout(fn, ms),
};

/** Start listening. Returns stop(); after stop no callback fires. */
export function startVoice(opts: VoiceOptions): { stop: () => void } {
	const deps = { ...defaultDeps, ...opts.deps };
	let stopped = false;
	let socket: WebSocket | null = null;
	let stopAudio: (() => void) | null = null;
	let stream: MediaStream | null = null;
	let failures = 0;

	const connect = () => {
		if (stopped) return;
		const ws = deps.openSocket(voiceUrl(location.origin, opts.workspaceSlug, opts.keyterms));
		socket = ws;
		ws.addEventListener("open", () => {
			if (stopped || socket !== ws) return;
			failures = 0;
			opts.onState("listening");
		});
		ws.addEventListener("message", (e) => {
			if (stopped || socket !== ws) return;
			let m: { message_type?: string; text?: string };
			try {
				m = JSON.parse(String(e.data));
			} catch {
				return;
			}
			if (m.message_type === "partial_transcript") opts.onPartial(m.text ?? "");
			else if (m.message_type?.startsWith("committed_transcript")) opts.onCommitted(m.text ?? "");
		});
		ws.addEventListener("close", () => {
			if (stopped || socket !== ws) return;
			socket = null;
			const wait = RECONNECT_DELAYS_MS[failures];
			failures++;
			if (wait === undefined) {
				opts.onState("failed");
				return;
			}
			opts.onState("reconnecting");
			deps.setTimer(connect, wait);
		});
	};

	opts.onState("connecting");
	void (async () => {
		try {
			stream = await deps.getMic();
			if (stopped) return;
			stopAudio = await deps.startAudio(stream, (pcm) => {
				if (stopped || !socket || socket.readyState !== WebSocket.OPEN) return;
				socket.send(
					JSON.stringify({
						message_type: "input_audio_chunk",
						audio_base_64: base64(pcm),
						commit: false,
						sample_rate: 16000,
					})
				);
			});
			connect();
		} catch {
			if (!stopped) opts.onState("failed");
		}
	})();

	return {
		stop() {
			if (stopped) return;
			stopped = true;
			try {
				socket?.close();
			} catch {}
			stopAudio?.();
			for (const t of stream?.getTracks() ?? []) t.stop();
			opts.onState("stopped");
		},
	};
}
