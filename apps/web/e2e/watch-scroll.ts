/**
 * Runs in every document. Writes a console line each time the page scrolls or changes
 * height, with what happened just before. A failed test's trace shows the lines beside its
 * actions and requests.
 *
 * Reads sizes only in scroll, resize and ResizeObserver callbacks, where layout is already
 * up to date: forcing a layout anywhere else could itself move the page.
 */
export function watchScroll() {
	const RECENT_MS = 500;
	const recent: { at: number; what: string }[] = [];
	const note = (what: string) => {
		recent.push({ at: performance.now(), what });
		if (recent.length > 20) recent.shift();
	};
	const name = (node: Node | null) => {
		if (!(node instanceof Element)) return node?.nodeName ?? "nothing";
		const id = node.id && `#${node.id}`;
		return [node.localName + id, ...Array.from(node.classList).slice(0, 3)].join(".");
	};

	new MutationObserver((changes) => {
		for (const { target, addedNodes, removedNodes } of changes) {
			for (const node of Array.from(removedNodes)) note(`-${name(node)} in ${name(target)}`);
			for (const node of Array.from(addedNodes)) note(`+${name(node)} in ${name(target)}`);
		}
	}).observe(document, { childList: true, subtree: true });
	document.addEventListener("focusin", (event) => note(`focus ${name(event.target as Node)}`), true);
	for (const [owner, method] of [
		[window, "scroll"],
		[window, "scrollTo"],
		[window, "scrollBy"],
		[Element.prototype, "scrollIntoView"],
	] as [Record<string, unknown>, string][]) {
		const original = owner[method] as (...args: unknown[]) => unknown;
		owner[method] = function (this: unknown, ...args: unknown[]) {
			note(`${method}(${JSON.stringify(args).slice(1, -1)})`);
			return original.apply(this, args);
		};
	}

	let last = "";
	const report = () => {
		const root = document.documentElement;
		const now = `scroll ${Math.round(scrollY)}, page ${root.scrollHeight}, viewport ${innerHeight}`;
		if (now === last) return;
		const time = performance.now();
		const before = recent
			.splice(0)
			.filter(({ at }) => time - at < RECENT_MS)
			.map(({ at, what }) => `${what} (${Math.round(time - at)} ms ago)`);
		console.debug(`[page moved] ${last || "start"} -> ${now}; ${before.join(", ") || "no changes before it"}`);
		last = now;
	};
	addEventListener("scroll", report, { passive: true });
	addEventListener("resize", report);
	const sizes = new ResizeObserver(report);
	const observe = () => {
		sizes.disconnect();
		sizes.observe(document.documentElement);
		sizes.observe(document.body);
	};
	document.addEventListener("DOMContentLoaded", observe);
	// The router replaces the body.
	document.addEventListener("astro:after-swap", observe);
}
