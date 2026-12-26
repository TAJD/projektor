import { describe, expect, it } from "vitest";
import { tr } from "./messages/tr";

const BOARD_STATUSES = ["Backlog", "Todo", "In Progress", "In Review", "Done"];

describe("Turkish help status names", () => {
	it("uses the board's default status names in the glossary definition", () => {
		const definition = tr["help.term.status.definition"] ?? "";
		for (const status of BOARD_STATUSES) expect(definition).toContain(status);
	});

	it("uses the same names in the workflow steps", () => {
		expect(tr["help.workflow.step2"]).toContain("Backlog");
		expect(tr["help.workflow.step3"]).toContain("In Progress");
		expect(tr["help.workflow.step4"]).toContain("In Review");
		expect(tr["help.workflow.step5"]).toContain("Done");
	});
});
