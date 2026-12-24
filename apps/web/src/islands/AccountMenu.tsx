import { useEffect, useId, useRef, useState } from "preact/hooks";
import { getLocales, locale, messageRef, renderUiError, t, type UiError } from "../i18n";
import { setLocale } from "../i18n/client";
import { ApiError, apiFetch } from "../utils/api-client";
import { clearAllDrafts } from "../utils/drafts";
import { localeUpper } from "../utils/locale-text";
import {
	applyPrefsToDocument,
	type DensityPref,
	readPrefs,
	type SidebarPref,
	type ThemePref,
	writePrefs,
} from "../utils/prefs";
import { PUBLIC_VIEWER_EMAIL } from "../utils/public-viewer";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { ChevronDownIcon } from "./ui/icons";
import { Popover, Portal } from "./ui/Popover";

interface Props {
	workspaceSlug?: string;
}

interface MeResponse {
	user: { id: string; email: string; name: string };
	needsDisplayName?: boolean;
}

const POPOVER_MARGIN = 8;

function initials(name: string, email: string): string {
	const source = name.trim() || email;
	const parts = source.split(/\s+/).filter(Boolean);
	if (parts.length >= 2) return localeUpper(parts[0][0] + parts[1][0]);
	return localeUpper(source.slice(0, 2));
}

function apiErrorMessage(err: unknown): string {
	if (err instanceof ApiError && err.detail && err.detail !== String(err.status)) return err.detail;
	return err instanceof Error ? err.message : String(err);
}

function PreferencesSection() {
	const [density, setDensity] = useState<DensityPref>("comfortable");
	const [sidebar, setSidebar] = useState<SidebarPref>("expanded");
	const [theme, setTheme] = useState<ThemePref>("system");
	const [languageBusy, setLanguageBusy] = useState(false);
	const [languageError, setLanguageError] = useState(false);
	const languageId = useId();
	const languageLabelId = `${languageId}-label`;
	const currentLocale = locale.value;

	useEffect(() => {
		const prefs = readPrefs();
		setDensity(prefs.density);
		setSidebar(prefs.sidebar);
		setTheme(prefs.theme);
	}, []);

	function update(
		patch: Partial<{ density: DensityPref; sidebar: SidebarPref; theme: ThemePref }>
	) {
		const prefs = { ...readPrefs(), ...patch };
		writePrefs(prefs);
		applyPrefsToDocument(prefs);
		setDensity(prefs.density);
		setSidebar(prefs.sidebar);
		setTheme(prefs.theme);
		const collapseToggle = document.querySelector(".sidebar-collapse-toggle");
		collapseToggle?.setAttribute(
			"aria-label",
			prefs.sidebar === "collapsed" ? t("shell.sidebar.expand") : t("shell.sidebar.collapse")
		);
		collapseToggle?.setAttribute("aria-expanded", prefs.sidebar === "collapsed" ? "false" : "true");
	}

	async function changeLanguage(code: string) {
		if (code === currentLocale || languageBusy) return;
		setLanguageBusy(true);
		setLanguageError(false);
		try {
			const changed = await setLocale(code);
			if (!changed) setLanguageError(true);
		} finally {
			setLanguageBusy(false);
		}
	}

	return (
		<div class="preferences-section">
			{/* NN/g: all three theme choices visible at once, instead of only the sidebar
			    button that cycles through states it doesn't show. */}
			<div class="preferences-row">
				<span>{t("account.theme")}</span>
				<fieldset class="preferences-toggle-group">
					<legend class="sr-only">{t("account.theme")}</legend>
					{(["system", "light", "dark"] as const).map((themeOption) => (
						<button
							key={themeOption}
							type="button"
							class="preferences-toggle-btn"
							aria-pressed={theme === themeOption}
							onClick={() => update({ theme: themeOption })}
						>
							{themeOption === "system"
								? t("shell.theme.system")
								: themeOption === "light"
									? t("shell.theme.light")
									: t("shell.theme.dark")}
						</button>
					))}
				</fieldset>
			</div>
			<div class="preferences-row">
				<span>{t("account.density")}</span>
				<fieldset class="preferences-toggle-group">
					<legend class="sr-only">{t("account.density")}</legend>
					<button
						type="button"
						class="preferences-toggle-btn"
						aria-pressed={density === "comfortable"}
						onClick={() => update({ density: "comfortable" })}
					>
						{t("account.density.comfortable")}
					</button>
					<button
						type="button"
						class="preferences-toggle-btn"
						aria-pressed={density === "compact"}
						onClick={() => update({ density: "compact" })}
					>
						{t("account.density.compact")}
					</button>
				</fieldset>
			</div>
			<div class="preferences-row">
				<span>{t("account.sidebar")}</span>
				<fieldset class="preferences-toggle-group">
					<legend class="sr-only">{t("account.sidebar")}</legend>
					<button
						type="button"
						class="preferences-toggle-btn"
						aria-pressed={sidebar === "expanded"}
						onClick={() => update({ sidebar: "expanded" })}
					>
						{t("account.sidebar.expanded")}
					</button>
					<button
						type="button"
						class="preferences-toggle-btn"
						aria-pressed={sidebar === "collapsed"}
						onClick={() => update({ sidebar: "collapsed" })}
					>
						{t("account.sidebar.collapsed")}
					</button>
				</fieldset>
			</div>
			{getLocales().length > 1 && (
				<>
					<div class="preferences-row">
						<span id={languageLabelId}>{t("account.language")}</span>
						<select
							id={languageId}
							class="select-native"
							aria-labelledby={languageLabelId}
							value={currentLocale}
							disabled={languageBusy}
							onChange={(event) => {
								const next = (event.currentTarget as HTMLSelectElement).value;
								void changeLanguage(next);
							}}
						>
							{getLocales().map((definition) => (
								<option key={definition.code} value={definition.code}>
									{definition.label}
								</option>
							))}
						</select>
					</div>
					{languageError && (
						<p class="preferences-error" role="alert">
							{t("account.languageFailed")}
						</p>
					)}
				</>
			)}
		</div>
	);
}

function DisplayNameDialog({
	mode,
	currentName,
	workspaceSlug,
	onSaved,
	onSkipped,
	onClose,
}: {
	mode: "prompt" | "edit";
	currentName: string;
	workspaceSlug?: string;
	onSaved: (name: string) => void;
	onSkipped: () => void;
	onClose: () => void;
}) {
	const [name, setName] = useState(() => (mode === "edit" ? currentName : ""));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<UiError | null>(null);
	const inputId = useId();

	async function handleSave(e: Event) {
		e.preventDefault();
		const trimmed = name.trim();
		if (!trimmed) {
			setError(messageRef("account.displayName.required"));
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const res = await apiFetch<{ user: { name: string } }>("/auth/me", {
				method: "PATCH",
				workspaceSlug: resolveWorkspaceSlug(workspaceSlug),
				body: { name: trimmed },
			});
			onSaved(res.user.name);
		} catch (err) {
			setError(apiErrorMessage(err));
		} finally {
			setBusy(false);
		}
	}

	async function handleSkip() {
		setBusy(true);
		setError(null);
		try {
			await apiFetch("/auth/me", {
				method: "PATCH",
				workspaceSlug: resolveWorkspaceSlug(workspaceSlug),
				body: { skip: true },
			});
			onSkipped();
		} catch (err) {
			setError(apiErrorMessage(err));
		} finally {
			setBusy(false);
		}
	}

	const title =
		mode === "prompt" ? t("account.displayName.promptTitle") : t("account.displayName.edit");

	// The top bar gets a CSS `transform` when it hides on scroll (Base.astro's
	// `.topbar-hidden`). A transformed ancestor becomes the containing block for a
	// `position: fixed` descendant, so a dialog rendered inside the top bar would
	// be moved off screen with it while the modal locks page scrolling — leaving
	// the person stuck. Portal to `document.body`, the same way Popover does.
	return (
		<Portal
			into={document.body}
			vnode={
				<Dialog open onClose={busy ? () => {} : onClose} ariaLabel={title}>
					<form onSubmit={handleSave}>
						<h2 class="text-lg font-semibold m-0 mb-1 text-text-base">{title}</h2>
						<p class="text-sm text-text-muted m-0 mb-4">{t("account.displayName.description")}</p>
						<Field
							label={t("account.displayName.label")}
							htmlFor={inputId}
							class="flex flex-col gap-1 mb-4"
						>
							<Input
								id={inputId}
								type="text"
								placeholder={currentName}
								value={name}
								onInput={(e) => {
									setName((e.target as HTMLInputElement).value);
									setError(null);
								}}
								maxLength={100}
								disabled={busy}
							/>
						</Field>
						{error && <FormError class="mb-3">{renderUiError(error)}</FormError>}
						<div class="flex gap-2 justify-end">
							{mode === "prompt" ? (
								<Button type="button" variant="outline" disabled={busy} onClick={handleSkip}>
									{t("account.displayName.skip")}
								</Button>
							) : (
								<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
									{t("common.cancel")}
								</Button>
							)}
							<Button type="submit" variant="primary" disabled={busy || !name.trim()}>
								{busy ? t("common.saving") : t("common.save")}
							</Button>
						</div>
					</form>
				</Dialog>
			}
		/>
	);
}

function AccountMenuPopover({
	menuId,
	popoverRef,
	pos,
	user,
	redirectTarget,
	onEditDisplayName,
}: {
	menuId: string;
	popoverRef: { current: HTMLDivElement | null };
	pos: { top: number; right: number };
	user: { email: string; name: string };
	redirectTarget: string;
	onEditDisplayName: () => void;
}) {
	return (
		<Popover
			id={menuId}
			strategy="portal-fixed"
			class="popover-account-menu"
			elementRef={popoverRef}
			position={pos}
		>
			<div class="account-menu-identity">
				<div class="account-menu-identity-name">{user.name}</div>
				<div class="account-menu-identity-email">{user.email}</div>
			</div>
			<div role="menu" aria-label={t("account.menu")}>
				<button
					type="button"
					role="menuitem"
					class="account-menu-item w-full text-left bg-transparent border-0 cursor-pointer font-[inherit]"
					onClick={onEditDisplayName}
				>
					{t("account.displayName.edit")}
				</button>
				<a
					role="menuitem"
					class="account-menu-item"
					href={`/auth/login?redirect_url=${encodeURIComponent(redirectTarget)}`}
				>
					{t("account.refreshSession")}
				</a>
				<a
					role="menuitem"
					class="account-menu-item"
					href="/cdn-cgi/access/logout"
					// PROJ-431: don't leave one user's unsent drafts on a shared device.
					onClick={() => clearAllDrafts()}
				>
					{t("account.logOut")}
				</a>
			</div>
			<PreferencesSection />
		</Popover>
	);
}

function useAccountUser(workspaceSlug: string | undefined) {
	const [user, setUser] = useState<{ email: string; name: string } | null>(null);
	const [needsDisplayName, setNeedsDisplayName] = useState(false);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let cancelled = false;
		apiFetch<MeResponse>("/auth/me", {
			workspaceSlug: resolveWorkspaceSlug(workspaceSlug),
			on401: "throw",
		})
			.then((data) => {
				if (cancelled) return;
				if (data.user.email === PUBLIC_VIEWER_EMAIL) {
					setFailed(true);
					return;
				}
				setUser({ email: data.user.email, name: data.user.name });
				setNeedsDisplayName(data.needsDisplayName === true);
			})
			.catch(() => {
				if (!cancelled) setFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug]);

	return { user, setUser, needsDisplayName, setNeedsDisplayName, failed };
}

// PROJ-419-style portal: the top bar this menu lives in gets a CSS
// `transform` when hidden on scroll (see Base.astro's .topbar-hidden),
// which would otherwise become the containing block for a `position:
// fixed` popover and break its positioning. Portalling to document.body
// sidesteps that, same as GlossaryHelp's popover.
function useCloseOnOutsideOrEscape(
	open: boolean,
	isInside: (node: Node) => boolean,
	onOutsideClick: () => void,
	onEscape: () => void
) {
	useEffect(() => {
		if (!open) return;
		function onPointerDown(e: MouseEvent) {
			if (!(e.target instanceof Node) || !isInside(e.target)) onOutsideClick();
		}
		function onKeyDown(e: KeyboardEvent) {
			if (e.key === "Escape") onEscape();
		}
		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);
}

// PROJ-428: replaces the old unlabeled Log in/Log out emoji links. The app is
// entirely behind Cloudflare Access, so there's no true logged-out state to
// render here — "Refresh session" and "Log out" are manual escape hatches for
// re-challenging or ending the CF Access session (see apps/api/src/routes/auth.ts).
export function AccountMenu({ workspaceSlug }: Props) {
	const { user, setUser, needsDisplayName, setNeedsDisplayName, failed } =
		useAccountUser(workspaceSlug);
	const [open, setOpen] = useState(false);
	const [editingName, setEditingName] = useState(false);
	const [promptDismissed, setPromptDismissed] = useState(false);
	const [popoverPos, setPopoverPos] = useState<{ top: number; right: number } | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const popoverRef = useRef<HTMLDivElement>(null);
	const menuId = useId();

	function isInside(node: Node) {
		return !!(rootRef.current?.contains(node) || popoverRef.current?.contains(node));
	}

	function openMenu() {
		const rect = triggerRef.current?.getBoundingClientRect();
		if (rect) {
			setPopoverPos({
				top: rect.bottom + 4,
				right: Math.max(POPOVER_MARGIN, window.innerWidth - rect.right),
			});
		}
		setOpen(true);
	}

	useCloseOnOutsideOrEscape(
		open,
		isInside,
		() => setOpen(false),
		() => {
			setOpen(false);
			triggerRef.current?.focus();
		}
	);

	if (failed) {
		return (
			<a href="/auth/login" class="account-menu-login">
				{t("account.login")}
			</a>
		);
	}

	if (!user) {
		return (
			<button type="button" class="account-menu-trigger" disabled aria-label={t("account.loading")}>
				<span class="account-menu-avatar" aria-hidden="true">
					···
				</span>
			</button>
		);
	}

	const redirectTarget = typeof location !== "undefined" ? location.href : "/";

	const showPrompt = !editingName && needsDisplayName && !promptDismissed;
	const dialogMode: "prompt" | "edit" | null = editingName ? "edit" : showPrompt ? "prompt" : null;

	return (
		<div class="account-menu" ref={rootRef}>
			<button
				ref={triggerRef}
				type="button"
				class="account-menu-trigger"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-controls={open ? menuId : undefined}
				aria-label={t("account.trigger", { name: user.name || user.email })}
				onClick={() => (open ? setOpen(false) : openMenu())}
			>
				<span class="account-menu-avatar" aria-hidden="true">
					{initials(user.name, user.email)}
				</span>
				<span class="account-menu-name">{user.name || user.email}</span>
				<span class="account-menu-caret" aria-hidden="true">
					<ChevronDownIcon className="h-4 w-4" aria-hidden="true" />
				</span>
			</button>
			{open && popoverPos && (
				<AccountMenuPopover
					menuId={menuId}
					popoverRef={popoverRef}
					pos={popoverPos}
					user={user}
					redirectTarget={redirectTarget}
					onEditDisplayName={() => {
						setOpen(false);
						setEditingName(true);
					}}
				/>
			)}
			{dialogMode && (
				<DisplayNameDialog
					mode={dialogMode}
					currentName={user.name || user.email}
					workspaceSlug={workspaceSlug}
					onSaved={(nextName) => {
						setUser({ ...user, name: nextName });
						setNeedsDisplayName(false);
						setEditingName(false);
					}}
					onSkipped={() => {
						setNeedsDisplayName(false);
						setPromptDismissed(true);
					}}
					onClose={() => {
						if (editingName) setEditingName(false);
						else setPromptDismissed(true);
					}}
				/>
			)}
		</div>
	);
}
