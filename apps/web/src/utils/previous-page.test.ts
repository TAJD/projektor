import { afterEach, describe, expect, it } from "vitest";
import { previousPage, recordPreviousPage } from "./previous-page";

type W = { __projektorPreviousPage?: string };

afterEach(() => {
	delete (window as W).__projektorPreviousPage;
});

describe("previous-page", () => {
	it("is null until a page is recorded", () => {
		expect(previousPage()).toBeNull();
	});

	it("stores a URL's href", () => {
		recordPreviousPage(new URL("http://localhost/issues?project=A"));
		expect(previousPage()).toBe("http://localhost/issues?project=A");
	});

	it("stores a string as given and the latest call wins", () => {
		recordPreviousPage("http://localhost/epics");
		recordPreviousPage("http://localhost/issues");
		expect(previousPage()).toBe("http://localhost/issues");
	});

	it("is shared on window so separate chunks see the same value", () => {
		recordPreviousPage("http://localhost/issues");
		expect((window as W).__projektorPreviousPage).toBe("http://localhost/issues");
	});
});
