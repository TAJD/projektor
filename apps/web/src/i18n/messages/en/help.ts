export const help = {
	"help.description":
		"A quick reference for the terms used around Projektor — useful if you're new to this kind of team-planning tool.",
	"help.glossary.about": "About {term}",
	"help.glossary.definitionLabel": "{term} definition",
	"help.glossary.epic.definition":
		"A large body of work broken down into several smaller, related issues.",
	"help.glossary.epic.label": "Epic",
	"help.glossary.groups.definition":
		"Teams of members that share the same project access permissions.",
	"help.glossary.groups.label": "Groups",
	"help.glossary.sprint.definition":
		"A fixed time window (often 1-2 weeks) used to plan and track a batch of issues together.",
	"help.glossary.sprint.label": "Sprint",
	"help.glossary.tokens.definition":
		"API keys that let external tools or AI agents act on your behalf.",
	"help.glossary.tokens.label": "Tokens",
	"help.heading": "Help",
	"help.keyConcepts": "Key concepts",
	"help.quickCapture.afterButton": "button in the top bar, or press",
	"help.quickCapture.afterEnter":
		". The shortcut does nothing while you are typing in a field or editor.",
	"help.quickCapture.afterMacShortcut": "on a Mac). Type a title and press",
	"help.quickCapture.beforeButton": "To save a thought without leaving the page, use the",
	"help.term.comments.definition":
		"Discussion and updates attached to an issue — including the completion report an agent or teammate leaves when their work is ready to check.",
	"help.term.comments.label": "Comments",
	"help.term.epic.definition":
		"A large body of work broken down into several smaller, related issues.",
	"help.term.epic.label": "Epic",
	"help.term.groups.definition": "Teams of members that share the same project access permissions.",
	"help.term.groups.label": "Groups",
	"help.term.issue.definition":
		"A single piece of work — a bug to fix, a feature to build, a task to do. The basic unit everything else is organised around.",
	"help.term.issue.label": "Issue",
	"help.term.priority.definition": "How urgent an issue is: Urgent, High, Medium, Low, or None.",
	"help.term.priority.label": "Priority",
	"help.term.project.definition":
		"A named body of work (e.g. “Website Redesign”). Every issue lives inside a project.",
	"help.term.project.label": "Project",
	"help.term.sprint.definition":
		"A fixed time window (often 1–2 weeks) used to plan and track a batch of issues together.",
	"help.term.sprint.label": "Sprint",
	"help.term.status.definition":
		"Where an issue is in its life: Backlog (not started) → Todo (ready to start) → In Progress (being worked on) → In Review (done, being checked) → Done.",
	"help.term.status.label": "Status",
	"help.term.tokens.definition":
		"API keys that let external tools or AI agents act on your behalf.",
	"help.term.tokens.label": "Tokens",
	"help.workflow": "Typical workflow",
	"help.workflow.step1": "Someone creates an issue describing work to do.",
	"help.workflow.step2":
		"Issues are triaged and moved out of the Backlog once they're ready to start.",
	"help.workflow.step3": "Someone — or an AI agent — picks it up and works on it (In Progress).",
	"help.workflow.step4": "When the work's done, it moves to In Review for a check.",
	"help.workflow.step5": "Once accepted, it's marked Done.",
} as const;

export type HelpKey = keyof typeof help;
