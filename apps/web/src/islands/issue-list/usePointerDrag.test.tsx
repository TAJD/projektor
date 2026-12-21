import { act, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hitTest, pointerCancel, pointerDown, pointerMove, pointerUp } from "../../test/pointer";
import { LONG_PRESS_MS, type PointerDragConfig, usePointerDrag } from "./usePointerDrag";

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
	});

	it("keeps the browser's link menu from opening on a long press", () => {
		const { source } = setup(true);
		pointerDown(source, 100, 300, "touch");
		const menu = new Event("contextmenu", { bubbles: true, cancelable: true });
		source.dispatchEvent(menu);
		expect(menu.defaultPrevented).toBe(true);
		pointerUp(100, 300, "touch");
	});
});
