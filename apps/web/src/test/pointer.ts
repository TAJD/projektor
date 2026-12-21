// Pointer-event helpers for drag tests (PROJ-1192). jsdom does no layout, so
// `document.elementFromPoint` doesn't exist: `hitTest` stands in for it and decides what
// is "under the pointer".
import { fireEvent } from "@testing-library/preact";
import { afterEach } from "vitest";

let under: Element | null = null;

/** Make `el` the element under the pointer from now on. */
export function hitTest(el: Element | null): void {
	under = el;
	document.elementFromPoint = () => under;
}

afterEach(() => {
	under = null;
	delete (document as { elementFromPoint?: unknown }).elementFromPoint;
	// A finished drag swallows clicks until the next gesture begins; begin one so it can't
	// eat the next test's first click.
	window.dispatchEvent(new Event("pointerdown"));
});

type PointerKind = "mouse" | "touch" | "pen";

function init(x: number, y: number, pointerType: PointerKind) {
	return { clientX: x, clientY: y, pointerType, pointerId: 1, isPrimary: true, button: 0 };
}

export function pointerDown(el: Element, x = 100, y = 100, pointerType: PointerKind = "mouse") {
	fireEvent.pointerDown(el, init(x, y, pointerType));
}

export function pointerMove(x: number, y: number, pointerType: PointerKind = "mouse") {
	fireEvent.pointerMove(document.body, init(x, y, pointerType));
}

export function pointerUp(x: number, y: number, pointerType: PointerKind = "mouse") {
	fireEvent.pointerUp(document.body, init(x, y, pointerType));
}

export function pointerCancel(pointerType: PointerKind = "touch") {
	fireEvent.pointerCancel(document.body, init(0, 0, pointerType));
}

/** A mouse drag from `source` that lets go over `target`. */
export function mouseDrag(source: Element, target: Element) {
	hitTest(source);
	pointerDown(source, 100, 100);
	hitTest(target);
	pointerMove(100, 140);
	pointerUp(100, 140);
}
