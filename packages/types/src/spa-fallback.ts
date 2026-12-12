export function spaFallbackPage(pathname: string): string | null {
	if (/^\/projects\/[^/]+\/issues\/\d+\//.test(pathname)) return "/issues/view/index.html";
	if (/^\/projects\/view\/[^/]+/.test(pathname)) return "/projects/view/index.html";
	if (/^\/share\//.test(pathname)) return "/share/view/index.html";
	if (/^\/feedback\/[^/]+/.test(pathname)) return "/feedback/view/index.html";
	if (/^\/wiki\/[^/]+\/?$/.test(pathname)) return "/wiki/view/index.html";
	return null;
}
