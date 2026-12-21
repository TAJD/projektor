import { act, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hitTest, pointerCancel, pointerDown, pointerMove, pointerUp } from "../../test/pointer";
import {
	dropTargetAt,
	LONG_PRESS_MS,
	type PointerDragConfig,
	usePointerDrag,
} from "./usePointerDrag";

function Harness({ config }: { config: PointerDragConfig }) {
	const drag = usePointerDrag(config);
	return (
		<div>
			<div data-drag-id="a" data-testid="item">
				<a href="/issues/a" data-testid="source" {...drag.sourceProps("a")}>
					Card A <button type="button">Pick</button>
				</a>
			</div>
			<div data-testid="target">Target</div>
			<output data-testid="dragging">{drag.dragId ?? "none"}</output>
		</div>
	);
}

function RowHarness({ config }: { config: PointerDragConfig }) {
	const drag = usePointerDrag(config);
	return (
		<div data-drag-id="a" data-testid="row" {...drag.pressProps("a")}>
			<a href="/issues/a">Row A</a>
			<button type="button" data-testid="handle" {...drag.sourceProps("a")}>
				Handle
			</button>
			<div class="select-menu">Menu text</div>
			<output data-testid="dragging">{drag.dragId ?? "none"}</output>
		</div>
	);
}

function setup(longPress = false) {
	const config = { longPress, onOver: vi.fn(), onDrop: vi.fn(), onEnd: vi.fn() };
	const onClick = vi.fn();
	render(<Harness config={config} />);
	const source = screen.getByTestId("source");
	source.addEventListener("click", (e) => {
		e.preventDefault();
		onClick();
	});
	const target = screen.getByTestId("target");
	hitTest(source);
	return { config, onClick, source, target };
}

const ghost = () => document.querySelector("[data-drag-ghost]");
const dragging = () => screen.getByTestId("dragging").textContent;

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(window, "scrollBy").mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("usePointerDrag — mouse", () => {
	it("starts past the move threshold, lifts a copy, and drops on what is under the pointer", () => {
		const { config, source, target } = setup();
		pointerDown(source, 100, 300);
		pointerMove(102, 301);
		expect(dragging()).toBe("none");

		hitTest(target);
		act(() => pointerMove(100, 340));
		expect(dragging()).toBe("a");
		expect(ghost()).not.toBeNull();
		expect(ghost()?.textContent).toContain("Card A");
		expect(config.onOver).toHaveBeenLastCalledWith("a", target);

		act(() => pointerUp(100, 340));
		expect(config.onDrop).toHaveBeenCalledWith("a", target);
		expect(config.onEnd).toHaveBeenCalledTimes(1);
		expect(dragging()).toBe("none");
		expect(ghost()).toBeNull();
		fireEvent.click(document.body);
	});

	it("leaves a click that never moved as a click: no drag, and the link still gets it", () => {
		const { config, onClick, source } = setup();
		pointerDown(source, 100, 300);
		pointerUp(100, 300);
		fireEvent.click(source);
		expect(config.onDrop).not.toHaveBeenCalled();
		expect(config.onEnd).not.toHaveBeenCalled();
		expect(onClick).toHaveBeenCalledTimes(1);
	});

	it("swallows the click that ends a drag, so dropping a card doesn't open it", () => {
		const { onClick, source } = setup();
		pointerDown(source, 100, 300);
		act(() => pointerMove(100, 340));
		act(() => pointerUp(100, 340));
		fireEvent.click(source);
		expect(onClick).not.toHaveBeenCalled();

		pointerDown(source, 100, 300);
		pointerUp(100, 300);
		fireEvent.click(source);
		expect(onClick).toHaveBeenCalledTimes(1);
	});

	it("cancels on Escape without dropping", () => {
		const { config, source, target } = setup();
		pointerDown(source, 100, 300);
		hitTest(target);
		act(() => pointerMove(100, 340));
		act(() => {
			fireEvent.keyDown(window, { key: "Escape" });
		});
		expect(dragging()).toBe("none");
		expect(ghost()).toBeNull();
		expect(config.onEnd).toHaveBeenCalledTimes(1);
		pointerUp(100, 340);
		fireEvent.click(document.body);
		expect(config.onDrop).not.toHaveBeenCalled();
	});

	it("ignores a press on a control inside the source", () => {
		const { config } = setup();
		pointerDown(screen.getByRole("button", { name: "Pick" }), 100, 300);
		act(() => pointerMove(100, 340));
		expect(dragging()).toBe("none");
		expect(config.onOver).not.toHaveBeenCalled();
	});

	it("ignores a secondary button", () => {
		const { source } = setup();
		fireEvent.pointerDown(source, {
			clientX: 100,
			clientY: 300,
			pointerType: "mouse",
			pointerId: 1,
			isPrimary: true,
			button: 2,
		});
		act(() => pointerMove(100, 340));
		expect(dragging()).toBe("none");
	});

	it("scrolls the window while the pointer is held near its bottom edge", () => {
		const { source } = setup();
		pointerDown(source, 100, 300);
		act(() => pointerMove(100, window.innerHeight - 4));
		act(() => {
			vi.advanceTimersByTime(50);
		});
		expect(window.scrollBy).toHaveBeenCalledWith(0, expect.any(Number));
		const [, dy] = vi.mocked(window.scrollBy).mock.calls[0] as unknown as [number, number];
		expect(dy).toBeGreaterThan(0);
		act(() => pointerUp(100, window.innerHeight - 4));
		fireEvent.click(document.body);
	});
});

describe("usePointerDrag — touch", () => {
	it("on a long-press source, drags only once the press has been held", () => {
		const { config, source, target } = setup(true);
		pointerDown(source, 100, 300, "touch");
		pointerMove(103, 302, "touch");
		act(() => {
			vi.advanceTimersByTime(LONG_PRESS_MS - 1);
		});
		expect(dragging()).toBe("none");
		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(dragging()).toBe("a");
		expect(ghost()).not.toBeNull();

		hitTest(target);
		act(() => pointerMove(100, 360, "touch"));
		act(() => pointerUp(100, 360, "touch"));
		expect(config.onDrop).toHaveBeenCalledWith("a", target);
	});

	it("on a long-press source, a touch that moves first is a scroll and never drags", () => {
		const { config, source } = setup(true);
		pointerDown(source, 100, 300, "touch");
		pointerMove(100, 280, "touch");
		act(() => {
			vi.advanceTimersByTime(LONG_PRESS_MS * 2);
		});
		pointerUp(100, 200, "touch");
		expect(dragging()).toBe("none");
		expect(config.onOver).not.toHaveBeenCalled();
		expect(config.onDrop).not.toHaveBeenCalled();
	});

	it("on a long-press source, a quick tap is a tap", () => {
		const { config, onClick, source } = setup(true);
		pointerDown(source, 100, 300, "touch");
		act(() => {
			vi.advanceTimersByTime(100);
		});
		pointerUp(100, 300, "touch");
		fireEvent.click(source);
		act(() => {
			vi.advanceTimersByTime(LONG_PRESS_MS);
		});
		expect(dragging()).toBe("none");
		expect(config.onDrop).not.toHaveBeenCalled();
		expect(onClick).toHaveBeenCalledTimes(1);
	});

	it("on a handle, drags on the first move without waiting", () => {
		const { source } = setup(false);
		pointerDown(source, 100, 300, "touch");
		act(() => pointerMove(100, 320, "touch"));
		expect(dragging()).toBe("a");
		act(() => pointerUp(100, 320, "touch"));
	});

	it("pointercancel ends the drag without dropping", () => {
		const { config, source } = setup(true);
		pointerDown(source, 100, 300, "touch");
		act(() => {
			vi.advanceTimersByTime(LONG_PRESS_MS);
		});
		act(() => pointerCancel());
		expect(dragging()).toBe("none");
		expect(ghost()).toBeNull();
		expect(config.onEnd).toHaveBeenCalledTimes(1);
		expect(config.onDrop).not.toHaveBeenCalled();
	});

	it("blocks the page scroll (touchmove) only while a drag is under way", () => {
		const { source } = setup(true);
		pointerDown(source, 100, 300, "touch");
		const before = new Event("touchmove", { bubbles: true, cancelable: true });
		source.dispatchEvent(before);
		expect(before.defaultPrevented).toBe(false);

		act(() => {
			vi.advanceTimersByTime(LONG_PRESS_MS);
		});
		const during = new Event("touchmove", { bubbles: true, cancelable: true });
		source.dispatchEvent(during);
		expect(during.defaultPrevented).toBe(true);
		act(() => pointerUp(100, 300, "touch"));
		fireEvent.click(source);
	});

	it("listens for touchmove without passive, so it can stop the scroll", () => {
		const add = vi.spyOn(HTMLElement.prototype, "addEventListener");
		setup(true);
		const calls = add.mock.calls.filter(([type]) => type === "touchmove");
		expect(calls.length).toBeGreaterThan(0);
		for (const [, , options] of calls) {
			const passive = typeof options === "object" && options !== null && options.passive;
			expect(passive).toBeFalsy();
		}
	});

	const nativePress = (el: Element, type: string) => {
		const ev = new Event(type, { bubbles: true, cancelable: true });
		el.dispatchEvent(ev);
		return ev.defaultPrevented;
	};

	it.each(["contextmenu", "selectstart", "dragstart"])(
		"stops the browser's own %s while a touch is down, and only then",
		(type) => {
			const { source } = setup(true);
			pointerDown(source, 100, 300, "touch");
			expect(nativePress(source, type)).toBe(true);
			pointerUp(100, 300, "touch");
			expect(nativePress(source, type)).toBe(false);

			pointerDown(source, 100, 300, "mouse");
			expect(nativePress(source, type)).toBe(false);
			pointerUp(100, 300, "mouse");
		}
	);

	it("lifts the copy under the finger and vibrates once when the press completes", () => {
		const vibrate = vi.fn();
		vi.stubGlobal("navigator", { vibrate });
		const { source } = setup(true);
		pointerDown(source, 100, 300, "touch");
		expect(vibrate).not.toHaveBeenCalled();
		act(() => {
			vi.advanceTimersByTime(LONG_PRESS_MS);
		});
		expect(vibrate).toHaveBeenCalledTimes(1);
		expect((ghost() as HTMLElement).style.transform).toContain("scale(1.03)");
		act(() => pointerCancel());
		vi.unstubAllGlobals();
	});

	it("neither enlarges the copy nor vibrates for a handle or a mouse drag", () => {
		const vibrate = vi.fn();
		vi.stubGlobal("navigator", { vibrate });
		const { source } = setup(false);
		for (const kind of ["touch", "mouse"] as const) {
			pointerDown(source, 100, 300, kind);
			act(() => pointerMove(100, 320, kind));
			expect((ghost() as HTMLElement).style.transform).not.toContain("scale");
			act(() => pointerCancel(kind));
		}
		expect(vibrate).not.toHaveBeenCalled();
		vi.unstubAllGlobals();
	});
});

describe("usePointerDrag — a row with its own handle", () => {
	function setupRow() {
		const config = { onOver: vi.fn(), onDrop: vi.fn(), onEnd: vi.fn() };
		render(<RowHarness config={config} />);
		const row = screen.getByTestId("row");
		hitTest(row);
		return { config, row, handle: screen.getByTestId("handle") };
	}
	const hold = () =>
		act(() => {
			vi.advanceTimersByTime(LONG_PRESS_MS);
		});

	it("lifts on a long press anywhere on the row", () => {
		setupRow();
		pointerDown(screen.getByText("Row A"), 100, 300, "touch");
		hold();
		expect(dragging()).toBe("a");
		act(() => pointerCancel());
	});

	it("ignores a mouse, so its text can still be selected", () => {
		const { row } = setupRow();
		pointerDown(row, 100, 300);
		act(() => pointerMove(100, 360));
		hold();
		expect(dragging()).toBe("none");
		pointerUp(100, 360);
	});

	it("still drags at once from the handle", () => {
		const { handle } = setupRow();
		pointerDown(handle, 100, 300, "touch");
		act(() => pointerMove(100, 320, "touch"));
		expect(dragging()).toBe("a");
		act(() => pointerCancel());
	});

	it("does not lift from an open menu inside the row", () => {
		setupRow();
		pointerDown(screen.getByText("Menu text"), 100, 300, "touch");
		hold();
		expect(dragging()).toBe("none");
	});
});

describe("usePointerDrag — ending a drag that went wrong", () => {
	it("cancels when a move arrives with the mouse button already up (a lost pointerup)", () => {
		const { config, onClick, source, target } = setup();
		pointerDown(source, 100, 300);
		hitTest(target);
		act(() => pointerMove(100, 340));
		act(() => pointerMove(100, 360, "mouse", 0));
		expect(dragging()).toBe("none");
		expect(ghost()).toBeNull();
		expect(document.body.style.userSelect).toBe("");
		expect(document.body.style.cursor).toBe("");
		expect(config.onEnd).toHaveBeenCalledTimes(1);
		// The next click is a fresh one: it must not drop, and it must reach the link.
		pointerDown(source, 100, 360);
		pointerUp(100, 360);
		fireEvent.click(source);
		expect(config.onDrop).not.toHaveBeenCalled();
		expect(onClick).toHaveBeenCalledTimes(1);
	});

	it("cancels when the window loses focus", () => {
		const { config, source } = setup();
		pointerDown(source, 100, 300);
		act(() => pointerMove(100, 340));
		act(() => {
			window.dispatchEvent(new Event("blur"));
		});
		expect(dragging()).toBe("none");
		expect(ghost()).toBeNull();
		pointerUp(100, 340);
		fireEvent.click(document.body);
		expect(config.onDrop).not.toHaveBeenCalled();
	});

	it("cancels when the page is hidden", () => {
		const { config, source } = setup();
		pointerDown(source, 100, 300);
		act(() => pointerMove(100, 340));
		vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
		act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
		});
		expect(dragging()).toBe("none");
		expect(config.onEnd).toHaveBeenCalledTimes(1);
		pointerUp(100, 340);
		fireEvent.click(document.body);
		expect(config.onDrop).not.toHaveBeenCalled();
	});

	it("after Escape, still swallows the click of a release that comes much later", () => {
		const { onClick, source } = setup();
		pointerDown(source, 100, 300);
		act(() => pointerMove(100, 340));
		act(() => {
			fireEvent.keyDown(window, { key: "Escape" });
		});
		act(() => {
			vi.advanceTimersByTime(2000);
		});
		pointerUp(100, 300);
		fireEvent.click(source);
		expect(onClick).not.toHaveBeenCalled();
	});

	it("tears down on unmount mid-drag: no ghost, body restored, later events do nothing", () => {
		const config = { onOver: vi.fn(), onDrop: vi.fn(), onEnd: vi.fn() };
		const { unmount } = render(<Harness config={config} />);
		const source = screen.getByTestId("source");
		hitTest(source);
		pointerDown(source, 100, 300);
		act(() => pointerMove(100, 340));
		expect(ghost()).not.toBeNull();
		unmount();
		expect(ghost()).toBeNull();
		expect(document.body.style.userSelect).toBe("");
		expect(document.body.style.cursor).toBe("");
		pointerMove(100, 380);
		pointerUp(100, 380);
		expect(config.onDrop).not.toHaveBeenCalled();
	});

	it("ignores a second finger (isPrimary false)", () => {
		const { source } = setup();
		fireEvent.pointerDown(source, {
			clientX: 100,
			clientY: 300,
			pointerType: "touch",
			pointerId: 2,
			isPrimary: false,
			button: 0,
			buttons: 1,
		});
		act(() => pointerMove(100, 340, "touch"));
		expect(dragging()).toBe("none");
	});

	it("lets a click through once the swallow has expired", () => {
		const { onClick, source } = setup();
		pointerDown(source, 100, 300);
		act(() => pointerMove(100, 340));
		act(() => pointerUp(100, 340));
		act(() => {
			vi.advanceTimersByTime(500);
		});
		fireEvent.click(source);
		expect(onClick).toHaveBeenCalledTimes(1);
	});

	it("arms no swallow for a touch drag that moved, which the browser never follows with a click", () => {
		const { source } = setup(false);
		pointerDown(source, 100, 300, "touch");
		act(() => pointerMove(100, 340, "touch"));
		act(() => pointerUp(100, 340, "touch"));
		const probe = new MouseEvent("click", { bubbles: true, cancelable: true });
		document.body.dispatchEvent(probe);
		expect(probe.defaultPrevented).toBe(false);
	});
});

describe("usePointerDrag — the lifted copy", () => {
	it("has no transition, so it keeps up with the pointer", () => {
		const { source } = setup();
		screen.getByTestId("item").style.transition = "all 150ms";
		pointerDown(source, 100, 300);
		act(() => pointerMove(100, 340));
		expect((ghost() as HTMLElement).style.transition).toBe("none");
		act(() => pointerUp(100, 340));
		fireEvent.click(document.body);
	});

	it("copies no id, data-testid or aria-controls into the page", () => {
		const { source } = setup();
		const button = screen.getByRole("button", { name: "Pick" });
		button.id = "pick-1";
		button.setAttribute("aria-controls", "pick-1-list");
		pointerDown(source, 100, 300);
		act(() => pointerMove(100, 340));
		const copy = ghost() as HTMLElement;
		for (const el of [copy, ...copy.querySelectorAll("*")]) {
			expect(el.hasAttribute("id")).toBe(false);
			expect(el.hasAttribute("data-testid")).toBe(false);
			expect(el.hasAttribute("aria-controls")).toBe(false);
		}
		expect(screen.getAllByTestId("source")).toHaveLength(1);
		act(() => pointerUp(100, 340));
		fireEvent.click(document.body);
	});
});

describe("dropTargetAt — gaps between items", () => {
	function list() {
		render(
			<div data-drag-list="" data-testid="list">
				<div data-drag-id="a">A</div>
				<div data-drag-id="b">B</div>
				<div data-drag-id="c">C</div>
			</div>
		);
		const rect = (top: number) => ({ top, bottom: top + 40, height: 40 }) as DOMRect;
		const [a, b, c] = ["a", "b", "c"].map(
			(id) => document.querySelector(`[data-drag-id="${id}"]`) as HTMLElement
		);
		a.getBoundingClientRect = () => rect(0);
		b.getBoundingClientRect = () => rect(60);
		c.getBoundingClientRect = () => rect(120);
		return { list: screen.getByTestId("list"), a, b, c };
	}

	it("returns the item itself when the pointer is on one", () => {
		const { b } = list();
		hitTest(b);
		expect(dropTargetAt(10, 70)).toBe(b);
	});

	it("resolves a gap or the padding to the nearest item, and below the last to the last", () => {
		const { list: el, a, b, c } = list();
		hitTest(el);
		expect(dropTargetAt(10, 45)).toBe(a);
		expect(dropTargetAt(10, 57)).toBe(b);
		expect(dropTargetAt(10, 400)).toBe(c);
	});

	it("leaves a point outside any list alone", () => {
		list();
		hitTest(document.body);
		expect(dropTargetAt(10, 400)).toBe(document.body);
	});
});
