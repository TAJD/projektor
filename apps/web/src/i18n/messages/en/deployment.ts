/** Deployment settings page and its nav link. Keys start with `deployment.`. */
export const deployment = {
	"deployment.nav": "Deployment",
	"deployment.loading": "Loading the deployment…",
	"deployment.loadFailed": "Couldn't load the deployment.",
	"deployment.tryAgain": "Try again",
	"deployment.changeFailed": "That didn't work. Try again.",
	"deployment.refreshFailed":
		"The change was saved, but the list couldn't be refreshed. Reload the page.",
	"deployment.forbidden": "Only deployment administrators can see this page.",
	"deployment.lost": "You are no longer a deployment administrator, so nothing was changed.",
	"deployment.you": "(you)",
	"deployment.admins.title": "Administrators",
	"deployment.admins.email": "Email address",
	"deployment.admins.add": "Add administrator",
	"deployment.admins.invalid": "Enter an email address.",
	"deployment.admins.addedBy": "Added {date} by {email}",
	"deployment.admins.addedByConfig": "Added from configuration or database command",
	"deployment.admins.signedIn": "Has signed in",
	"deployment.admins.notSignedIn": "Has not signed in yet",
	"deployment.admins.remove": "Remove",
	"deployment.admins.removeNamed": "Remove {email}",
	"deployment.admins.removeTitle": "Remove administrator",
	"deployment.admins.removeBody":
		"{email} will stop managing the deployment straight away. Their workspace roles stay as they are.",
	"deployment.admins.removeOwns":
		"They own: {workspaces}. To change that, remove them in each workspace.",
	"deployment.admins.last": "You are the last administrator.",
	"deployment.admins.needSignedIn":
		"Another administrator has to sign in before you can remove yourself.",
	"deployment.workspaces.title": "Workspaces",
	"deployment.workspaces.owners": "Owners: {owners}",
	"deployment.workspaces.noOwner": "No owner",
	"deployment.workspaces.yourRole": "Your role: {role}",
	"deployment.workspaces.take": "Become owner",
	"deployment.workspaces.takeNamed": "Become owner of {name}",
	"deployment.workspaces.takeBody":
		"You will be able to see and change everything in {name}. This is recorded here and in the workspace's audit log.",
	"deployment.role.owner": "owner",
	"deployment.role.admin": "admin",
	"deployment.role.member": "member",
	"deployment.role.viewer": "viewer",
	"deployment.role.none": "not a member",
	"deployment.activity.title": "Activity",
	"deployment.activity.empty": "Nothing has been recorded yet.",
	"deployment.activity.more": "Load more",
	"deployment.activity.added": "{actor} added {target} as an administrator",
	"deployment.activity.removed": "{actor} removed {target} as an administrator",
	"deployment.activity.ownership": "{actor} became owner of {workspace}",
} as const;

export type DeploymentKey = keyof typeof deployment;
