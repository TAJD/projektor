// Pointer-event helpers for drag tests (PROJ-1192). jsdom does no layout, so
// `document.elementFromPoint` doesn't exist: `hitTest` stands in for it and decides what
// is "under the pointer".
import { fireEvent } from "@testing-library/preact";
import { afterEach, expect } from "vitest";

let under: Element | null = null;

/** Make `el` the element under the pointer from now on. */
export function hitTest(el: Element | null): void {
	under = el;
	document.elementFromPoint = () => under;
}

afterEach(() => {
	under = null;
	delete (document as { elementFromPoint?: unknown }).elementFromPoint;
	// A drag that ends arms a one-shot click swallow for the click the browser sends
	// next. A test that leaves one armed has left out that click, or the swallow leaked.
	const probe = new MouseEvent("click", { bubbles: true, cancelable: true });
	document.body.dispatchEvent(probe);
	expect(probe.defaultPrevented, "a drag left its click swallow armed").toBe(false);
});

type PointerKind = "mouse" | "touch" | "pen";

function init(x: number, y: number, pointerType: PointerKind, buttons: number) {
	return { clientX: x, clientY: y, pointerType, pointerId: 1, isPrimary: true, button: 0, buttons };
}

export function pointerDown(el: Element, x = 100, y = 100, pointerType: PointerKind = "mouse") {
	fireEvent.pointerDown(el, init(x, y, pointerType, 1));
}

/** A move with the button (or finger) still down, unless `buttons` says otherwise. */
export function pointerMove(x: number, y: number, pointerType: PointerKind = "mouse", buttons = 1) {
	fireEvent.pointerMove(document.body, init(x, y, pointerType, buttons));
}

export function pointerUp(x: number, y: number, pointerType: PointerKind = "mouse") {
	fireEvent.pointerUp(document.body, init(x, y, pointerType, 0));
}

export function pointerCancel(pointerType: PointerKind = "touch") {
	fireEvent.pointerCancel(document.body, init(0, 0, pointerType, 0));
}

/**
 * A mouse drag from `source` that lets go over `target`, ending with the click a
 * browser sends after the button comes up.
 */
export function mouseDrag(source: Element, target: Element) {
	hitTest(source);
	pointerDown(source, 100, 100);
	hitTest(target);
	pointerMove(100, 140);
	pointerUp(100, 140);
	fireEvent.click(document.body);
}
