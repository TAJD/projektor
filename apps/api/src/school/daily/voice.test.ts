import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ServiceCtx } from "../../services/types";
import { authHeaders, seedFixture } from "../../test/helpers";
import {
	cleanKeyterms,
	type RelaySocket,
	relay,
	reserveVoice,
	scribeUrl,
	VOICE_DAILY_LIMIT,
} from "./voice";

class FakeSocket implements RelaySocket {
	sent: string[] = [];
	closed: { code?: number; reason?: string } | null = null;
	private handlers: Record<string, ((e: { data: unknown }) => void)[]> = {};
	send(data: string) {
		this.sent.push(data);
	}
	close(code?: number, reason?: string) {
		this.closed = { code, reason };
	}
	addEventListener(type: string, fn: (e: { data: unknown }) => void) {
		if (!this.handlers[type]) this.handlers[type] = [];
		this.handlers[type].push(fn);
	}
	emit(type: string, data?: unknown) {
		for (const fn of this.handlers[type] ?? []) fn({ data });
	}
}

describe("voice relay", () => {
	it("passes only audio chunks up and every transcript down", () => {
		const screen = new FakeSocket();
		const scribe = new FakeSocket();
		relay(screen, scribe, { setTimer: (() => 0) as unknown as typeof setTimeout });
		const chunk = JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "AAAA" });
		screen.emit("message", chunk);
		screen.emit("message", JSON.stringify({ message_type: "session_config", model_id: "other" }));
		screen.emit("message", "not json");
		expect(scribe.sent).toEqual([chunk]);
		const said = JSON.stringify({ message_type: "partial_transcript", text: "作り物" });
		scribe.emit("message", said);
		expect(screen.sent).toEqual([said]);
	});

	it("closes both sides when one closes or time runs out", () => {
		const screen = new FakeSocket();
		const scribe = new FakeSocket();
		let fire: () => void = () => {};
		relay(screen, scribe, {
			setTimer: ((fn: () => void) => {
				fire = fn;
				return 0;
			}) as unknown as typeof setTimeout,
		});
		scribe.emit("close");
		expect(screen.closed).not.toBeNull();
		const a = new FakeSocket();
		const b = new FakeSocket();
		relay(a, b, {
			setTimer: ((fn: () => void) => {
				fire = fn;
				return 0;
			}) as unknown as typeof setTimeout,
		});
		fire();
		expect(a.closed?.reason).toBe("time_limit");
		expect(b.closed?.reason).toBe("time_limit");
	});

	it("builds the upstream URL with Japanese realtime settings and clean key terms", () => {
		const url = new URL(
			scribeUrl(cleanKeyterms(["アオイ", " アオイ ", "", "x".repeat(41), "ハルト"]))
		);
		expect(url.host).toBe("api.elevenlabs.io");
		expect(url.searchParams.get("language_code")).toBe("ja");
		expect(url.searchParams.getAll("keyterms")).toEqual(["アオイ", "ハルト"]);
	});

	it("counts connections per workspace per day and refuses viewers", async () => {
		const ctx = {
			kv: env.KV,
			workspaceId: crypto.randomUUID(),
			role: "member",
		} as unknown as ServiceCtx;
		const now = Date.parse("2026-12-11T00:00:00Z");
		for (let i = 0; i < VOICE_DAILY_LIMIT; i++) await reserveVoice(ctx, now);
		await expect(reserveVoice(ctx, now)).rejects.toThrow();
		await expect(reserveVoice(ctx, now + 86_400_000)).resolves.toBeUndefined();
		await expect(reserveVoice({ ...ctx, role: "viewer" } as ServiceCtx, now)).rejects.toThrow(
			"Insufficient"
		);
	});

	it("needs an upgrade, and is closed while the key is not set", async () => {
		const { workspace, token } = await seedFixture();
		const plain = await SELF.fetch(
			`http://localhost/api/school/daily/voice?workspace=${workspace.slug}`,
			{
				headers: { Authorization: `Bearer ${token}` },
			}
		);
		expect(plain.status).toBe(426);
		const upgrade = await SELF.fetch(
			`http://localhost/api/school/daily/voice?workspace=${workspace.slug}`,
			{
				headers: { Authorization: `Bearer ${token}`, Upgrade: "websocket" },
			}
		);
		expect(upgrade.status).toBe(404);
		const view = await SELF.fetch("http://localhost/api/school/daily", {
			headers: authHeaders(token, workspace.slug),
		});
		expect(((await view.json()) as { features: unknown }).features).toEqual({
			voice: false,
			ai: false,
			sheet: false,
		});
	});
});
