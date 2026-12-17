import { vi } from "vitest";

export function stubLocation(pathname: string, search = "") {
	const real = window.location;
	const replace = vi.fn();
	Object.defineProperty(window, "location", {
		configurable: true,
		value: {
			pathname,
			search,
			hash: "",
			origin: real.origin,
			host: real.host,
			hostname: real.hostname,
			href: `${real.origin}${pathname}${search}`,
			replace,
		},
	});
	return {
		replace,
		restore: () => Object.defineProperty(window, "location", { configurable: true, value: real }),
	};
}
