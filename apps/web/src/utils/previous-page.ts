type PreviousPageWindow = Window & { __projektorPreviousPage?: string };

export function recordPreviousPage(url: URL | string): void {
	if (typeof window === "undefined") return;
	(window as PreviousPageWindow).__projektorPreviousPage = typeof url === "string" ? url : url.href;
}

export function previousPage(): string | null {
	if (typeof window === "undefined") return null;
	return (window as PreviousPageWindow).__projektorPreviousPage ?? null;
}
