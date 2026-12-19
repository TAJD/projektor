import type { Context, Env, MiddlewareHandler } from "hono";
import { routePath } from "hono/route";

const WINDOW_MS = 10_000;
const MESSAGE_MAX = 2048;
const STACK_MAX = 4096;

export interface FlarebellBinding {
	report(event: object): Promise<unknown>;
}

export interface FlarebellOptions<E extends Env> {
	service: string;
	environment?: (env: E["Bindings"]) => string | undefined;
}

interface Version {
	id: string;
	tag?: string;
	timestamp?: string;
}

interface Window {
	endsAt: number;
	skipped: number;
}

const URL_QUERY = /(\bhttps?:\/\/[^\s?#"'`]+)\?[^\s"'`)]*/gi;
const MAYBE_EMAIL = /[\w.+-]+(@[\w-]+(?:\.[\w-]+)+)?/g;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const QUOTED = /(?<!\w)(["'`])(?:(?!\1)[^\n])*\1(?!\w)/g;
const ID = /\b(?=\w*\d)(?=\w*[a-z])\w{8,}\b/gi;
const NUMBER = /\d+(?:\.\d+)?/g;
const ID_SEGMENT =
	/^(?:\d+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[a-z]+-\d+|(?=.*\d)[\w-]{8,})$/i;

const scrub = (text: string) =>
	text
		.replace(URL_QUERY, "$1")
		.replace(MAYBE_EMAIL, (run, domain?: string) => (domain ? "[email]" : run));

const normalize = (message: string) =>
	message
		.replace(QUOTED, "<str>")
		.replace(UUID, "<uuid>")
		.replace(ID, "<id>")
		.replace(NUMBER, "<n>")
		.trim();

const collapsePath = (path: string) =>
	path
		.split("/")
		.map((segment) => (ID_SEGMENT.test(segment) ? ":id" : segment))
		.join("/");

function describe(thrown: unknown) {
	const { name, message, stack } =
		thrown instanceof Error
			? thrown
			: { name: "NonErrorThrown", message: String(thrown), stack: undefined };
	return {
		name,
		message: scrub(message.slice(0, MESSAGE_MAX)),
		...(stack && { stack: scrub(stack.slice(0, STACK_MAX)) }),
	};
}

function toEvent<E extends Env>(
	c: Context<E>,
	{ service, environment }: FlarebellOptions<E>,
	status: number,
	thrown: unknown
) {
	const env = c.env as { CF_VERSION_METADATA?: Version };
	const version = env.CF_VERSION_METADATA;
	return {
		service,
		environment: environment?.(c.env),
		route: routePath(c),
		path: scrub(c.req.path),
		method: c.req.method,
		status,
		error: thrown === undefined ? undefined : describe(thrown),
		version: version && { id: version.id, tag: version.tag, timestamp: version.timestamp },
	};
}

function dedupeKey({ route, path, method, status, error }: ReturnType<typeof toEvent>): string {
	const template = route && route !== "*" && route !== "/*" ? route : collapsePath(path);
	if (!error) return JSON.stringify([method, template, status]);
	const frame = error.stack?.match(/^\s+at (.+)$/m)?.[1].replace(/(?::\d+){1,2}(?=\)?$)/, "");
	return JSON.stringify([error.name, normalize(error.message), frame, template]);
}

export function flarebell<E extends Env = Env>(options: FlarebellOptions<E>): MiddlewareHandler<E> {
	const windows = new Map<string, Window>();

	function capture(c: Context<E>, status: number, thrown: unknown): void {
		const event = toEvent(c, options, status, thrown);
		const binding = (c.env as { FLAREBELL: FlarebellBinding }).FLAREBELL;
		const send = async (count: number) => {
			try {
				await binding.report({ ...event, count });
			} catch {}
		};

		const key = dedupeKey(event);
		const now = Date.now();
		const window = windows.get(key) ?? { endsAt: 0, skipped: 0 };
		const restart = () => {
			const { skipped } = window;
			window.skipped = 0;
			window.endsAt = Date.now() + WINDOW_MS;
			return skipped;
		};

		if (window.endsAt <= now) {
			for (const [other, { endsAt, skipped }] of windows) {
				if (endsAt <= now && skipped === 0) windows.delete(other);
			}
			windows.set(key, window);
			c.executionCtx.waitUntil(send(1 + restart()));
			return;
		}

		window.skipped += 1;
		if (window.skipped > 1) return;
		c.executionCtx.waitUntil(
			new Promise((resolve) => setTimeout(resolve, window.endsAt - now)).then(() =>
				window.skipped > 0 ? send(restart()) : undefined
			)
		);
	}

	function safely(c: Context<E>, status: number, thrown: unknown): void {
		try {
			capture(c, status, thrown);
		} catch {}
	}

	return async (c, next) => {
		try {
			await next();
		} catch (thrown) {
			safely(c, 500, thrown);
			throw thrown;
		}
		if (c.res.status >= 500) safely(c, c.res.status, c.error);
	};
}
