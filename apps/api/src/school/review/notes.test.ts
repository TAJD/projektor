// The sprint review's notes (made-up text only).
import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { authHeaders, seedMember, seedToken, seedUser, seedWorkspace } from "../../test/helpers";

const URL_BASE = "http://localhost/api/school/review/notes";

describe("sprint review notes", () => {
	let slug: string;
	let member: string;
	let viewer: string;
	beforeEach(async () => {
		const ws = await seedWorkspace();
		slug = ws.slug;
		const person = async (role: string) => {
			const u = await seedUser(`${role}-${crypto.randomUUID().slice(0, 8)}@example.com`);
			await seedMember(ws.id, u.id, role);
			return seedToken(ws.id, u.id);
		};
		member = await person("member");
		viewer = await person("viewer");
	});
	const get = (token: string, sprint = 5) =>
		SELF.fetch(`${URL_BASE}?sprint=${sprint}`, { headers: authHeaders(token, slug) });
	const post = (token: string, ops: unknown[]) =>
		SELF.fetch(URL_BASE, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ ops }),
		});

	it("takes the bot's copy without a revision, and a person's edit only on the revision they read", async () => {
		const first = await post(member, [
			{ op: "note", sprint: 5, field: "good", text: "作り物の良かったこと" },
			{ op: "note", sprint: 5, field: "reason:T-12", text: "作り物の理由" },
		]);
		expect(first.status).toBe(200);
		const read = (await (await get(member)).json()) as {
			notes: Record<string, { text: string; revision: string }>;
			canWrite: boolean;
		};
		expect(read.canWrite).toBe(true);
		expect(read.notes.good.text).toBe("作り物の良かったこと");
		expect(read.notes["reason:T-12"].text).toBe("作り物の理由");
		// A person who read an older revision does not overwrite.
		const stale = await post(member, [
			{ op: "note", sprint: 5, field: "good", text: "x", revision: "0" },
		]);
		expect(stale.status).toBe(409);
		expect(
			((await stale.json()) as { results: { note: { text: string } }[] }).results[0].note.text
		).toBe("作り物の良かったこと");
		// A good revision writes; empty text clears a field.
		const ok = await post(member, [
			{ op: "note", sprint: 5, field: "good", text: "直した", revision: read.notes.good.revision },
			{ op: "note", sprint: 6, field: "reason:T-12", text: "" },
			{ op: "note", sprint: 5, field: "reason:T-12", text: "" },
		]);
		expect(ok.status).toBe(200);
		const after = (await (await get(member)).json()) as { notes: Record<string, { text: string }> };
		expect(after.notes).toMatchObject({ good: { text: "直した" } });
		expect(Object.keys(after.notes)).toEqual(["good"]);
	});

	it("refuses viewers, unknown fields and long text", async () => {
		expect((await post(viewer, [{ op: "note", sprint: 5, field: "good", text: "x" }])).status).toBe(
			403
		);
		expect(((await (await get(viewer)).json()) as { canWrite: boolean }).canWrite).toBe(false);
		expect((await post(member, [{ op: "note", sprint: 5, field: "bad", text: "x" }])).status).toBe(
			400
		);
		expect(
			(await post(member, [{ op: "note", sprint: 5, field: "reason:T-1", text: "あ".repeat(201) }]))
				.status
		).toBe(400);
		expect(
			(await post(member, [{ op: "note", sprint: 5, field: "change", text: "x", by: "u" }])).status
		).toBe(400);
		expect((await SELF.fetch(`${URL_BASE}?sprint=5`)).status).toBe(401);
	});
});
