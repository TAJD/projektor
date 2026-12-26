import { vi } from "vitest";
import type { Sprint } from "../islands/SprintManager";

export const PROJECT = { id: "p1", name: "Projektor", key: "PROJ" };

export function makeSprint(over: Partial<Sprint> = {}): Sprint {
	return {
		id: "s1",
		number: 1,
		name: "Sprint 1",
		goal: "Ship it",
		status: "planned",
		startDate: null,
		endDate: null,
		projectId: "p1",
		createdAt: 1000,
		...over,
	};
}

interface Call {
	method: string;
	url: string;
	body?: Record<string, unknown>;
}

/** A stateful stand-in for the endpoints the sprint UI uses. */
export function fakeSprintApi(
	initial: Sprint[],
	opts: {
		canWrite?: boolean;
		issueCount?: number;
		/** Method → status and error body to answer with instead. */
		fail?: Record<string, { status: number; error?: unknown }>;
		failCount?: boolean;
	} = {}
) {
	const state = { sprints: [...initial] };
	const calls: Call[] = [];
	const reply = (data: unknown, status = 200) =>
		Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) });

	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((input: string, init: RequestInit = {}) => {
			const url = String(input);
			const method = init.method ?? "GET";
			const body = init.body ? JSON.parse(String(init.body)) : undefined;
			calls.push({ method, url, body });

			const failure = opts.fail?.[method];
			if (failure) return reply({ error: failure.error }, failure.status);

			if (url.includes("writable=true")) return reply(opts.canWrite === false ? [] : [PROJECT]);
			if (url.includes("/api/issues")) {
				if (opts.failCount) return reply({}, 500);
				return reply({ items: [], nextCursor: null, total: opts.issueCount ?? 0 });
			}
			if (url.includes("/api/projects?")) return reply([PROJECT]);
			if (url.includes("/api/projects/")) return reply(PROJECT);

			const id = url.match(/\/api\/sprints\/([^/?]+)/)?.[1];
			if (method === "POST") {
				const number = state.sprints.length + 1;
				state.sprints.push(makeSprint({ goal: null, ...body, id: `s${number}`, number }));
				return reply({ id: `s${number}`, number }, 201);
			}
			if (method === "PATCH") {
				state.sprints = state.sprints.map((s) => (s.id === id ? { ...s, ...body } : s));
				return reply({ ok: true });
			}
			if (method === "DELETE") {
				state.sprints = state.sprints.filter((s) => s.id !== id);
				return reply({ ok: true });
			}
			// A copy, as over HTTP: the component must not share the fake's array.
			return reply({ items: [...state.sprints] });
		})
	);

	const writes = () => calls.filter((c) => c.method !== "GET");
	return { state, calls, writes };
}
