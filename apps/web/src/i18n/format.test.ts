import { describe, expect, it } from "vitest";
import { formatMessage, MessageFormatError, messageParameterNames } from "./format";

describe("formatMessage", () => {
	it("interpolates named parameters", () => {
		expect(formatMessage("Deleted “{name}”.", { name: "alpha" }, "en")).toBe("Deleted “alpha”.");
	});

	it("lets a translation reorder the parameters", () => {
		const template = "{date} tarihinde {author} tarafından";
		expect(formatMessage(template, { author: "Ada", date: "3 Mart" }, "tr")).toBe(
			"3 Mart tarihinde Ada tarafından"
		);
	});

	it("formats English plural forms with locale-aware numbers", () => {
		const message = "{count, plural, one {# issue} other {# issues}}";
		expect(formatMessage(message, { count: 0 }, "en")).toBe("0 issues");
		expect(formatMessage(message, { count: 1 }, "en")).toBe("1 issue");
		expect(formatMessage(message, { count: 2 }, "en")).toBe("2 issues");
		expect(formatMessage(message, { count: 1250 }, "en")).toBe("1,250 issues");
	});

	it("formats Turkish plural forms and thousands groups", () => {
		const message = "{count, plural, one {# iş} other {# iş}}";
		expect(formatMessage(message, { count: 1 }, "tr")).toBe("1 iş");
		expect(formatMessage(message, { count: 2 }, "tr")).toBe("2 iş");
		expect(formatMessage(message, { count: 1250 }, "tr")).toBe("1.250 iş");
	});

	it("selects the plural branch by template locale and formats the number separately", () => {
		const message = "{count, plural, one {# issue} other {# issues}}";
		expect(formatMessage(message, { count: 1 }, "en", "ja")).toBe("1 issue");
		expect(formatMessage(message, { count: 1250 }, "en", "tr")).toBe("1.250 issues");
	});

	it("supports exact plural branches and offset", () => {
		const message =
			"{count, plural, offset:1 =0 {No issues} =1 {You} one {# other} other {# others}}";
		expect(formatMessage(message, { count: 0 }, "en")).toBe("No issues");
		expect(formatMessage(message, { count: 1 }, "en")).toBe("You");
		expect(formatMessage(message, { count: 2 }, "en")).toBe("1 other");
		expect(formatMessage(message, { count: 3 }, "en")).toBe("2 others");
	});

	it("requires every plural category for the template locale", () => {
		const polish =
			"{count, plural, one {# zadanie} few {# zadania} many {# zadań} other {# zadania}}";
		const incomplete = "{count, plural, one {# zadanie} other {# zadania}}";

		expect(formatMessage(polish, { count: 5 }, "pl")).toBe("5 zadań");
		expect(() => formatMessage(incomplete, { count: 5 }, "pl")).toThrow(MessageFormatError);
		expect(formatMessage("{count, plural, other {# 件}}", { count: 2 }, "ja")).toBe("2 件");
	});

	it("formats numbers with locale and named styles", () => {
		expect(formatMessage("{value, number}", { value: 1250 }, "tr")).toBe("1.250");
		expect(formatMessage("{value, number}", { value: 1250 }, "en")).toBe("1,250");
		expect(formatMessage("{value, number, integer}", { value: 1250.6 }, "en")).toBe("1,251");
		expect(formatMessage("{value, number, percent}", { value: 0.42 }, "en")).toBe("42%");
	});

	it("renders a missing parameter as empty text, never as raw braces", () => {
		expect(formatMessage("Saved {name}.", {}, "en")).toBe("Saved .");
		expect(formatMessage("{count, plural, one {# issue} other {# issues}}", {}, "en")).toBe("");
		expect(formatMessage("{value, number}", {}, "en")).toBe("");
	});

	it("supports literal braces", () => {
		expect(formatMessage("Use {{name}} literally", { name: "Ada" }, "en")).toBe(
			"Use {name} literally"
		);
	});

	it("throws on malformed messages so the caller can fall back to English", () => {
		expect(() => formatMessage("Hello {name", {}, "en")).toThrow(MessageFormatError);
		expect(() => formatMessage("{count, plural, one {# issue}}", { count: 2 }, "en")).toThrow(
			MessageFormatError
		);
		expect(() => formatMessage("{count, plural, one {# issue}}", { count: 1 }, "en")).toThrow(
			MessageFormatError
		);
		expect(() => formatMessage("{count, plural, bogus {x} other {y}}", { count: 2 }, "en")).toThrow(
			MessageFormatError
		);
		expect(() => formatMessage("{count, plural, other {# items}}", { count: 1 }, "en")).toThrow(
			MessageFormatError
		);
		expect(() => formatMessage("{value, number, wat}", { value: 1 }, "en")).toThrow(
			MessageFormatError
		);
	});
});

describe("messageParameterNames", () => {
	it("collects parameters from plain placeholders, plural branches and numbers", () => {
		expect(
			messageParameterNames(
				"{name} has {count, plural, one {# issue for {owner}} other {# issues for {owner}}} at {percent, number, percent}"
			)
		).toEqual(["count", "name", "owner", "percent"]);
	});

	it("validates the message while collecting parameters", () => {
		expect(() => messageParameterNames("{count, plural, one {# item}}")).toThrow(
			MessageFormatError
		);
	});

	it("requires the plural categories of a supplied locale", () => {
		expect(messageParameterNames("{count, plural, one {# item} other {# items}}", "en")).toEqual([
			"count",
		]);
		expect(() =>
			messageParameterNames("{count, plural, one {# item} other {# items}}", "pl")
		).toThrow(MessageFormatError);
	});
});
