export const shell = {
	"shell.closeNavigation": "Close navigation menu",
	"shell.help": "Help — glossary of terms",
	"shell.helpTitle": "Help",
	"shell.nav.connectAgent": "Connect Agent",
	"shell.nav.groups": "Groups",
	"shell.nav.myIssues": "My Issues",
	"shell.nav.projects": "Projects",
	"shell.offline": "You're offline — changes won't save until your connection returns.",
	"shell.openNavigation": "Open navigation menu",
	"shell.primaryNavigation": "Primary",
	"shell.settings": "Settings — Cloudflare resource limits",
	"shell.settingsTitle": "Settings",
	"shell.sidebar.collapse": "Collapse sidebar",
	"shell.sidebar.expand": "Expand sidebar",
	"shell.skipToContent": "Skip to content",
	"shell.theme": "Theme",
	"shell.theme.dark": "Dark",
	"shell.theme.light": "Light",
	"shell.theme.switch": "Theme: {current} — switch to {next}",
	"shell.theme.system": "System",
} as const;

export type ShellKey = keyof typeof shell;
