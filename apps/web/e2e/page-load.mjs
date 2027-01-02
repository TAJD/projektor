// Measures how long pages take to load in Chromium, from one or more release builds.
//
//   pnpm --filter @projektor/web page-load [--runs 5] [--pages board,issue] [name=release-stage ...]
//
// Each build gets its own server and the same data. Builds take turns on every page, so a
// change in the machine's speed affects them all. See "Measuring page loads" in README.md.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createSecureServer } from "node:http2";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { brotliCompressSync, constants } from "node:zlib";
import { chromium } from "@playwright/test";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "../../..");
const WRANGLER = join(ROOT, "apps/api/node_modules/wrangler/bin/wrangler.js");

const DEVICES = {
	desktop: {
		context: { viewport: { width: 1280, height: 800 } },
		network: { latency: 40, kbps: 10_000 },
		cpu: 1,
	},
	phone: {
		context: {
			viewport: { width: 390, height: 844 },
			deviceScaleFactor: 2,
			isMobile: true,
			hasTouch: true,
		},
		network: { latency: 150, kbps: 1_600 },
		cpu: 4,
	},
};

const ISSUES = 120;
const SHOWN = "Newest issue in the list";
const LAST_COMMENT = "The last comment on the issue";
const WIKI_OPENING = "The opening line of the long page";

const freePort = () =>
	new Promise((done) => {
		const probe = createServer().listen(0, "127.0.0.1", () => {
			const { port } = probe.address();
			probe.close(() => done(port));
		});
	});

async function startApp(stage, state) {
	cpSync(stage, join(state, "vendor"), { recursive: true });
	cpSync(join(stage, "wrangler.example.toml"), join(state, "wrangler.toml"));
	// One file, because wrangler takes about a second to start and report on each.
	const migrations = join(state, "vendor/migrations");
	const files = readdirSync(migrations).filter((file) => file.endsWith(".sql")).sort();
	const sql = files.map((file) => readFileSync(join(migrations, file), "utf8")).join("\n");
	rmSync(migrations, { recursive: true });
	mkdirSync(migrations);
	writeFileSync(join(migrations, "0001_all.sql"), sql);
	const config = ["--config", join(state, "wrangler.toml"), "--persist-to", join(state, "data")];
	const migrate = spawn(
		process.execPath,
		[WRANGLER, "d1", "migrations", "apply", "projektor", "--local", ...config],
		{
			cwd: join(ROOT, "apps/api"),
			env: { ...process.env, CI: "1" },
			stdio: ["ignore", "ignore", "inherit"],
		}
	);
	const [code] = await once(migrate, "exit");
	if (code !== 0) throw new Error(`The migrations for ${stage} failed`);
	const port = await freePort();
	const server = spawn(process.execPath, [join(HERE, "serve.mjs"), state, String(port)], {
		stdio: ["ignore", "pipe", "inherit", "ipc"],
	});
	await new Promise((done, fail) => {
		server.stdout.on("data", (text) => String(text).includes("Ready on") && done());
		server.once("exit", (code) => fail(new Error(`serve.mjs exited with ${code}`)));
	});
	return { port, server };
}

async function seed(port) {
	const base = `http://127.0.0.1:${port}`;
	const call = async (method, path, body, headers = {}) => {
		const res = await fetch(base + path, {
			method,
			headers: {
				"Content-Type": "application/json",
				"X-Workspace-Slug": "projektor",
				Connection: "close",
				...headers,
			},
			body: body && JSON.stringify(body),
		});
		if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${await res.text()}`);
		return res.json();
	};
	await call("GET", "/bootstrap", undefined, { "X-Bootstrap-Secret": "e2e" });
	const me = await call("GET", "/auth/me");
	if (me.needsDisplayName) await call("PATCH", "/auth/me", { skip: true });

	let project;
	for (let i = 1; i <= 12; i++) {
		const name = i === 12 ? "Last project" : `Project ${i}`;
		const made = await call("POST", "/api/projects", { name, key: `PL${i}` });
		project ??= made;
	}
	const statuses = ["backlog", "todo", "in_progress", "in_review", "done"];
	const priorities = ["urgent", "high", "medium", "low"];
	const paragraph =
		"Orders placed just before midnight are counted on the **next** day, because the report uses `UTC` and the shop does not. ";
	let issue;
	for (let i = 1; i <= ISSUES; i++) {
		issue = await call("POST", "/api/issues", {
			projectId: project.id,
			title: i === ISSUES ? SHOWN : `Issue ${i}: the daily report counts late orders twice`,
			body: `## Problem\n\n${paragraph.repeat(4)}\n\n- [ ] One\n- [ ] Two\n\n\`\`\`sql\nSELECT 1;\n\`\`\``,
			status: i === ISSUES ? "todo" : statuses[i % statuses.length],
			priority: priorities[i % priorities.length],
			labels: [`area-${i % 6}`],
		});
	}
	for (let i = 1; i <= 15; i++) {
		const body = i === 15 ? LAST_COMMENT : `Comment ${i}. ${paragraph}`;
		await call("POST", `/api/issues/${issue.id}/comments`, { body });
	}
	const section = (n) =>
		`## Section ${n}\n\n${paragraph.repeat(5)}\n\n- First point\n- Second point\n\n| Day | Orders |\n| --- | --- |\n| Monday | ${n} |\n| Tuesday | ${n * 2} |\n`;
	const wiki = await call("POST", "/api/wiki", {
		projectId: project.id,
		title: "Long page",
		content: `${WIKI_OPENING}.\n\n${Array.from({ length: 45 }, (_, i) => section(i + 1)).join("\n")}`,
	});
	return {
		projects: { path: "/", shows: "Last project" },
		issues: { path: `/issues?project=${project.key}`, view: "list", shows: SHOWN },
		board: { path: `/issues?project=${project.key}`, view: "board", shows: SHOWN },
		issue: { path: `/issues/view?id=${issue.id}`, shows: LAST_COMMENT },
		wiki: { path: `/wiki/${wiki.slug}`, shows: WIKI_OPENING },
	};
}

// Miniflare sends files uncompressed over HTTP/1.1. Cloudflare compresses them and uses
// HTTP/2 or later, which matters for a page that loads many small files.
async function startProxy(appPort, tls) {
	const compressed = new Map();
	const proxy = createSecureServer(tls, (req, res) => {
		const headers = Object.fromEntries(
			Object.entries(req.headers).filter(([name]) => !name.startsWith(":"))
		);
		headers.host = req.headers[":authority"];
		delete headers["accept-encoding"];
		const upstream = request(
			{ host: "127.0.0.1", port: appPort, method: req.method, path: req.url, headers, agent: false },
			async (from) => {
				const chunks = [];
				for await (const chunk of from) chunks.push(chunk);
				let body = Buffer.concat(chunks);
				const out = { ...from.headers };
				for (const name of ["connection", "keep-alive", "transfer-encoding", "content-length"])
					delete out[name];
				if (/text|javascript|json|svg|xml/.test(out["content-type"] ?? "") && body.length > 0) {
					const key = body.toString("base64");
					if (!compressed.has(key)) {
						const params = { [constants.BROTLI_PARAM_QUALITY]: 4 };
						compressed.set(key, brotliCompressSync(body, { params }));
					}
					body = compressed.get(key);
					out["content-encoding"] = "br";
				}
				if (res.stream.destroyed) return;
				res.writeHead(from.statusCode, out);
				res.end(body);
			}
		);
		upstream.on("error", () => res.stream.destroyed || res.stream.close());
		req.pipe(upstream);
	});
	const port = await freePort();
	await new Promise((done) => proxy.listen(port, "127.0.0.1", done));
	return { proxy, origin: `https://127.0.0.1:${port}` };
}

// Runs in the page before its own scripts.
function record({ shows, view }) {
	if (view) localStorage.setItem("issues-view", view);
	const seen = { shown: 0, largest: 0, shift: 0, tasks: [] };
	window.pageLoad = seen;
	const observe = (type, each) =>
		new PerformanceObserver((list) => list.getEntries().forEach(each)).observe({
			type,
			buffered: true,
		});
	observe("largest-contentful-paint", (entry) => {
		seen.largest = entry.startTime;
	});
	observe("layout-shift", (entry) => {
		if (!entry.hadRecentInput) seen.shift += entry.value;
	});
	observe("longtask", (entry) => seen.tasks.push([entry.startTime, entry.duration]));
	const watcher = new MutationObserver(() => {
		if (!document.querySelector("main")?.textContent.includes(shows)) return;
		watcher.disconnect();
		requestAnimationFrame(() => setTimeout(() => (seen.shown = performance.now())));
	});
	watcher.observe(document, { childList: true, subtree: true, characterData: true });
}

async function load(browser, origin, page, device) {
	const context = await browser.newContext({
		...device.context,
		ignoreHTTPSErrors: true,
		serviceWorkers: "block",
	});
	try {
		const tab = await context.newPage();
		const cdp = await context.newCDPSession(tab);
		await cdp.send("Network.enable");
		await cdp.send("Network.emulateNetworkConditions", {
			offline: false,
			latency: device.network.latency,
			downloadThroughput: (device.network.kbps * 1000) / 8,
			uploadThroughput: (device.network.kbps * 1000) / 8,
		});
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: device.cpu });
		let bytes = 0;
		let requests = 0;
		cdp.on("Network.loadingFinished", (event) => {
			bytes += event.encodedDataLength;
			requests++;
		});
		await tab.addInitScript(record, page);
		await tab.goto(origin + page.path, { waitUntil: "load" });
		await tab.waitForFunction(() => window.pageLoad.shown > 0);
		await tab.waitForLoadState("networkidle");
		const seen = await tab.evaluate(() => window.pageLoad);
		return {
			shown: seen.shown,
			largest: seen.largest,
			blocking: seen.tasks.reduce((sum, [, duration]) => sum + duration - 50, 0),
			shift: seen.shift,
			kb: bytes / 1000,
			requests,
		};
	} finally {
		await context.close();
	}
}

const middle = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const half = sorted.length >> 1;
	return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { runs: { type: "string", default: "5" }, pages: { type: "string" } },
});
const named = positionals.length ? positionals : [`current=${join(ROOT, "dist/release-stage")}`];
const work = mkdtempSync(join(tmpdir(), "page-load-"));
const builds = [];
let browser;
try {
	execFileSync(
		"openssl",
		["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1"].concat(
			["-keyout", join(work, "key.pem"), "-out", join(work, "cert.pem")]
		),
		{ stdio: "pipe" }
	);
	const tls = { key: readFileSync(join(work, "key.pem")), cert: readFileSync(join(work, "cert.pem")) };
	const started = await Promise.allSettled(
		named.map(async (pair, i) => {
			const at = pair.indexOf("=");
			const [name, stage] = [pair.slice(0, at), resolve(pair.slice(at + 1))];
			if (at < 1 || !existsSync(join(stage, "worker.js")))
				throw new Error(`${pair}: expected name=<a release-stage folder from build-release.sh>`);
			const build = { name, ...(await startApp(stage, join(work, name))) };
			builds[i] = build;
			build.pages = await seed(build.port);
			Object.assign(build, await startProxy(build.port, tls));
		})
	);
	for (const { reason } of started) if (reason) throw reason;
	console.error(`Ready after ${Math.round(performance.now() / 1000)} s`);
	browser = await chromium.launch();
	const wanted = values.pages?.split(",") ?? Object.keys(builds[0].pages);
	const results = new Map();
	// Round 0 only warms the servers and the compression cache.
	for (let round = 0; round <= Number(values.runs); round++) {
		for (const [device, settings] of Object.entries(DEVICES)) {
			for (const page of wanted) {
				for (const build of round % 2 ? builds : builds.toReversed()) {
					const result = await load(browser, build.origin, build.pages[page], settings);
					const key = `${device} | ${page} | ${build.name}`;
					if (round > 0) results.set(key, [...(results.get(key) ?? []), result]);
				}
			}
		}
	}
	console.log(
		"| Device | Page | Build | Content shown, ms (range) | Largest paint, ms | Blocking, ms | Layout shift | KB | Requests |"
	);
	console.log("|---|---|---|---|---|---|---|---|---|");
	for (const [key, runs] of [...results].sort(([a], [b]) => (a < b ? -1 : 1))) {
		const all = (field) => runs.map((run) => run[field]);
		const ms = (field) => Math.round(middle(all(field)));
		const range = `${Math.round(Math.min(...all("shown")))}–${Math.round(Math.max(...all("shown")))}`;
		console.log(
			`| ${key} | ${ms("shown")} (${range}) | ${ms("largest")} | ${ms("blocking")} | ${middle(all("shift")).toFixed(3)} | ${ms("kb")} | ${ms("requests")} |`
		);
	}
} catch (error) {
	console.error(error);
	process.exitCode = 1;
} finally {
	await browser?.close();
	for (const { proxy, server } of builds.filter(Boolean)) {
		proxy?.close();
		if (server.exitCode === null) {
			server.disconnect();
			await once(server, "exit");
		}
	}
	rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit();
