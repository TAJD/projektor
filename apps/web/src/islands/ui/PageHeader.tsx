import type { ComponentChildren } from "preact";
import { type MessageKey, t } from "../../i18n";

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
	titleKey,
	breadcrumb,
	keyBadge,
	actions,
	description,
	descriptionKey,
}: Readonly<{
	title?: ComponentChildren;
	titleKey?: MessageKey;
	breadcrumb?: Crumb[];
	keyBadge?: ComponentChildren;
	actions?: ComponentChildren;
	description?: string;
	descriptionKey?: MessageKey;
}>) {
	return (
		<header class="mb-4">
			{breadcrumb && (
				<nav
					aria-label={t("common.breadcrumb")}
					data-i18n-attr="aria-label:common.breadcrumb"
					class="mb-1 text-ui text-text-muted"
				>
					{breadcrumb.map((c, i) => (
						<span key={c.label}>
							{i > 0 && " / "}
							{c.href ? (
								<a
									href={c.href}
									class="inline-flex min-h-6 items-center text-text-muted hover:text-text-base"
								>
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
				<h1 class="page-title" data-i18n={titleKey}>
					{titleKey ? t(titleKey) : title}
				</h1>
				{keyBadge}
				{actions && <div class="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
			</div>
			{(description || descriptionKey) && (
				<p class="m-0 mt-1 text-sm text-text-muted" data-i18n={descriptionKey}>
					{descriptionKey ? t(descriptionKey) : description}
				</p>
			)}
		</header>
	);
}
