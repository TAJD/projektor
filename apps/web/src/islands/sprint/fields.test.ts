import { describe, expect, it } from "vitest";
import { makeField } from "../../test/sprint-api";
import {
	matchesChoices,
	mergeSprintFields,
	readChoices,
	validChoices,
	writeChoices,
} from "./fields";

const value = (key: string, v: string) => ({ key, label: key, type: "select", value: v });

describe("sprint fields", () => {
	it("lets a project's field win over the workspace one with the same key", () => {
		const fields = [
			makeField({ key: "squad", label: "Workspace squad" }),
			makeField({ key: "area", label: "Area" }),
			makeField({ key: "squad", label: "Project squad", projectId: "p1" }),
			makeField({ key: "other", projectId: "p2" }),
		];
		expect(mergeSprintFields(fields, "p1").map((f) => f.label)).toEqual(["Area", "Project squad"]);
	});

	it("matches only a sprint that has every chosen value", () => {
		const sprint = { customFields: [value("squad", "Red"), value("area", "Web")] };
		expect(matchesChoices(sprint, { squad: "Red", area: "Web" })).toBe(true);
		expect(matchesChoices(sprint, { squad: "Red", area: "API" })).toBe(false);
		expect(matchesChoices({}, { squad: "Red" })).toBe(false);
		expect(matchesChoices({}, {})).toBe(true);
	});

	it("drops unknown fields, unknown options and fields that aren't lists", () => {
		const fields = [
			makeField({ key: "squad", type: "select", options: ["Red"] }),
			makeField({ key: "note" }),
		];
		expect(validChoices({ squad: "Red", gone: "x", note: "hi" }, fields)).toEqual({ squad: "Red" });
		expect(validChoices({ squad: "Blue" }, fields)).toEqual({});
	});

	it("round-trips choices through the address, keeping other parameters", () => {
		const qs = writeChoices("project=PROJ&field.old=1", { squad: "Red & Blue" });
		expect(new URLSearchParams(qs).get("project")).toBe("PROJ");
		expect(readChoices(qs)).toEqual({ squad: "Red & Blue" });
	});
});
