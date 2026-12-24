export const account = {
	"account.density": "Density",
	"account.density.comfortable": "Comfortable",
	"account.density.compact": "Compact",
	"account.language": "Language",
	"account.languageFailed": "Couldn't change the language. Try again.",
	"account.loading": "Loading account",
	"account.logOut": "Log out",
	"account.login": "Log in",
	"account.menu": "Account",
	"account.refreshSession": "Refresh session",
	"account.sidebar": "Sidebar",
	"account.sidebar.collapsed": "Collapsed",
	"account.sidebar.expanded": "Expanded",
	"account.theme": "Theme",
	"account.trigger": "Account: {name}",
} as const;

export type AccountKey = keyof typeof account;
