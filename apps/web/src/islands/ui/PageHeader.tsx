import type { ComponentChildren } from "preact";

export interface Crumb {
	label: string;
	href?: string;
}

/**
 * Every page's heading: optional breadcrumb, the one h1, the project key badge and an actions
 * slot. Project pages lead their breadcrumb with "Projects" and show the key badge.
 */
export function PageHeader({
	title,
	breadcrumb,
	keyBadge,
	actions,
}: Readonly<{
	title: ComponentChildren;
	breadcrumb?: Crumb[];
	keyBadge?: string;
	actions?: ComponentChildren;
}>) {
	return (
		<header class="mb-4">
			{breadcrumb && (
				<nav aria-label="Breadcrumb" class="mb-1 text-ui text-text-muted">
					{breadcrumb.map((c, i) => (
						<span key={c.label}>
							{i > 0 && " / "}
							{c.href ? (
								<a href={c.href} class="text-text-muted hover:text-text-base">
									{c.label}
								</a>
							) : (
								c.label
							)}
						</span>
					))}
				</nav>
			)}
			<div class="flex flex-wrap items-center gap-2">
				<h1 class="page-title">{title}</h1>
				{keyBadge && <span class="badge font-mono text-text-muted">{keyBadge}</span>}
				{actions && <div class="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
			</div>
		</header>
	);
}
