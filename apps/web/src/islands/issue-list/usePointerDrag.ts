import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

/** A handle drag, and any mouse drag, starts once the pointer has moved this far. */
export const DRAG_THRESHOLD_PX = 4;
/** A touch on a long-press source becomes a drag after this long held still… */
export const LONG_PRESS_MS = 500;
/** …within this much movement. Moving further first is a scroll, not a drag. */
export const LONG_PRESS_SLOP_PX = 8;
/** Auto-scroll starts this close to the edge of the window or a scroll container. */
const EDGE_PX = 48;
const MAX_SCROLL_STEP_PX = 16;
/** How much a long press enlarges the lifted copy, so it shows from under a finger. */
const LIFT_SCALE = 1.03;
const LIFT_VIBRATE_MS = 10;
/** What a browser starts by itself from a long press: its menu, a selection, a link drag. */
const NATIVE_PRESS_EVENTS = ["contextmenu", "selectstart", "dragstart"];

const CONTROLS =
	"button, input, select, textarea, [role='combobox'], [role='listbox'], .select-menu";

export interface PointerDragConfig {
	/**
	 * Touch and pen start a drag only after a long press, so a swipe that begins on the
	 * source still scrolls (board cards). Without it, the source must have
	 * `touch-action: none` (a drag handle).
	 */
	longPress?: boolean;
	/** The element under the pointer while dragging; null when there is none. */
	onOver: (dragId: string, target: Element | null) => void;
	onDrop: (dragId: string, target: Element | null) => void;
	/** After a drop or a cancel. */
	onEnd: () => void;
}

export type DragSourceProps = Pick<
	JSX.HTMLAttributes<HTMLElement>,
	"onPointerDown" | "onTouchMove"
>;

interface Session {
	active: boolean;
	stop: (how: Ending) => void;
}

/**
 * How a drag ends. `drop`: the pointer came up. `cancel`: Esc, or the window lost focus
 * or was hidden, with the button possibly still down. `abandon`: the pointer is already
 * gone (pointercancel, a lost pointerup, unmount).
 */
type Ending = "drop" | "cancel" | "abandon";

/**
 * One drag for mouse, touch and pen (PROJ-1192), in place of HTML5 drag-and-drop,
 * which mobile browsers never start from a touch. Spread `sourceProps(id)` on the
 * element that starts the drag. The lifted copy is the source's closest
 * `[data-drag-id]` element (the row or card), and the caller hit-tests drop targets
 * from the element under the pointer.
 */
export function usePointerDrag(config: PointerDragConfig) {
	const [dragId, setDragId] = useState<string | null>(null);
	const configRef = useRef(config);
	configRef.current = config;
	const sessionRef = useRef<Session | null>(null);

	useEffect(() => () => sessionRef.current?.stop("abandon"), []);

	const begin = (e: PointerEvent, id: string, longPress: boolean) => {
		const source = e.currentTarget as HTMLElement;
		const item = source.closest<HTMLElement>("[data-drag-id]") ?? source;
		const touch = e.pointerType !== "mouse";
		const waitForPress = touch && longPress;
		const pointerId = e.pointerId;
		const start = { x: e.clientX, y: e.clientY };
		const at = { ...start };
		const offset = { x: 0, y: 0 };
		let ghost: HTMLElement | null = null;
		let frame = 0;
		let bodyStyle = { userSelect: "", webkitUserSelect: "", cursor: "" };

		const hit = () => dropTargetAt(at.x, at.y);
		const place = () => {
			if (!ghost) return;
			const scale = waitForPress ? ` scale(${LIFT_SCALE})` : "";
			ghost.style.transform = `translate(${at.x - offset.x}px, ${at.y - offset.y}px)${scale}`;
		};
		const tick = () => {
			if (autoScroll(at.x, at.y)) configRef.current.onOver(id, hit());
			frame = requestAnimationFrame(tick);
		};
		const activate = () => {
			session.active = true;
			clearTimeout(timer);
			const rect = item.getBoundingClientRect();
			offset.x = start.x - rect.left;
			offset.y = start.y - rect.top;
			ghost = liftCopy(item, rect);
			// Grow around the finger, not the middle of a wide row.
			ghost.style.transformOrigin = `${offset.x}px ${offset.y}px`;
			place();
			const { userSelect, webkitUserSelect, cursor } = document.body.style;
			bodyStyle = { userSelect, webkitUserSelect, cursor };
			// Safari only knows the prefixed property.
			Object.assign(document.body.style, {
				userSelect: "none",
				webkitUserSelect: "none",
				cursor: "grabbing",
			});
			if (waitForPress) navigator.vibrate?.(LIFT_VIBRATE_MS);
			setDragId(id);
			configRef.current.onOver(id, hit());
			frame = requestAnimationFrame(tick);
		};

		const onMove = (ev: PointerEvent) => {
			if (ev.pointerId !== pointerId) return;
			// The mouse came up where we didn't see it (another window, an OS dialog).
			if (ev.pointerType === "mouse" && ev.buttons === 0) {
				stop("abandon");
				return;
			}
			at.x = ev.clientX;
			at.y = ev.clientY;
			if (session.active) {
				place();
				configRef.current.onOver(id, hit());
				return;
			}
			const moved = Math.hypot(at.x - start.x, at.y - start.y);
			if (waitForPress) {
				if (moved > LONG_PRESS_SLOP_PX) stop("abandon");
			} else if (moved > DRAG_THRESHOLD_PX) {
				activate();
			}
		};
		const onUp = (ev: PointerEvent) => {
			if (ev.pointerId !== pointerId) return;
			at.x = ev.clientX;
			at.y = ev.clientY;
			stop("drop");
		};
		const onCancel = (ev: PointerEvent) => {
			if (ev.pointerId === pointerId) stop("abandon");
		};
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key !== "Escape" || !session.active) return;
			ev.preventDefault();
			stop("cancel");
		};
		const onBlur = () => stop("cancel");
		const onVisibility = () => {
			if (document.visibilityState === "hidden") stop("cancel");
		};
		// A finger that moved is a drag or a scroll, and the browser sends no click after it.
		const clickFollows = () =>
			!touch || Math.hypot(at.x - start.x, at.y - start.y) <= LONG_PRESS_SLOP_PX;
		const preventNative = (ev: Event) => {
			if (touch) ev.preventDefault();
		};

		const stop = (how: Ending) => {
			clearTimeout(timer);
			cancelAnimationFrame(frame);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			window.removeEventListener("keydown", onKey, true);
			for (const type of NATIVE_PRESS_EVENTS) {
				window.removeEventListener(type, preventNative, true);
			}
			window.removeEventListener("blur", onBlur);
			document.removeEventListener("visibilitychange", onVisibility);
			sessionRef.current = null;
			if (!session.active) return;
			ghost?.remove();
			Object.assign(document.body.style, bodyStyle);
			if (how === "drop") {
				if (clickFollows()) swallowNextClick();
				configRef.current.onDrop(id, hit());
			} else if (how === "cancel") {
				// The button may still be down: the click comes with its release, however late.
				swallowClickOnRelease(pointerId, clickFollows);
			}
			configRef.current.onEnd();
			setDragId(null);
		};

		const session: Session = { active: false, stop };
		sessionRef.current = session;
		const timer = waitForPress ? window.setTimeout(activate, LONG_PRESS_MS) : 0;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		window.addEventListener("keydown", onKey, true);
		for (const type of NATIVE_PRESS_EVENTS) window.addEventListener(type, preventNative, true);
		window.addEventListener("blur", onBlur);
		document.addEventListener("visibilitychange", onVisibility);
	};

	const propsFor = (id: string, longPress: boolean, mouse: boolean): DragSourceProps => ({
		onPointerDown: (e: PointerEvent) => {
			if (sessionRef.current || !e.isPrimary) return;
			if (e.pointerType === "mouse" && (!mouse || e.button !== 0)) return;
			const control = (e.target as Element).closest(CONTROLS);
			const source = e.currentTarget as Element;
			if (control && control !== source && source.contains(control)) return;
			begin(e, id, longPress);
		},
		// Once a drag is under way, keep the touch from scrolling the page. This has to
		// be a listener on the touched element: one added on window after the touch
		// began is passive, so it can't cancel the scroll.
		onTouchMove: (e: TouchEvent) => {
			if (sessionRef.current?.active && e.cancelable) e.preventDefault();
		},
	});

	return {
		dragId,
		sourceProps: (id: string) => propsFor(id, !!config.longPress, true),
		/** For a row with its own handle: a long press on touch lifts it, a mouse does nothing. */
		pressProps: (id: string) => propsFor(id, true, false),
	};
}

/** A copy of the dragged row or card that follows the pointer. */
function liftCopy(item: HTMLElement, rect: DOMRect): HTMLElement {
	const copy = item.cloneNode(true) as HTMLElement;
	copy.removeAttribute("data-drag-id");
	// The copy is decoration: it must not duplicate ids, test ids or ARIA references.
	for (const el of [copy, ...copy.querySelectorAll("[id], [data-testid], [aria-controls]")]) {
		el.removeAttribute("id");
		el.removeAttribute("data-testid");
		el.removeAttribute("aria-controls");
	}
	let ghost = copy;
	if (item.tagName === "TR") {
		// A row outside its table loses its column widths: give each cell its own back.
		const cells = Array.from(item.children) as HTMLElement[];
		cells.forEach((cell, i) => {
			(copy.children[i] as HTMLElement).style.width = `${cell.getBoundingClientRect().width}px`;
		});
		ghost = document.createElement("table");
		ghost.style.borderCollapse = "collapse";
		ghost.appendChild(copy);
	}
	ghost.setAttribute("aria-hidden", "true");
	ghost.setAttribute("data-drag-ghost", "");
	Object.assign(ghost.style, {
		position: "fixed",
		left: "0",
		top: "0",
		margin: "0",
		width: `${rect.width}px`,
		zIndex: "1000",
		pointerEvents: "none",
		// A card's own hover transition would make every move animate and trail the pointer.
		transition: "none",
		background: "var(--surface)",
		boxShadow: "0 10px 28px rgb(0 0 0 / 0.22)",
	});
	document.body.appendChild(ghost);
	return ghost;
}

/**
 * The drop target under a point: the `[data-drag-id]` item there or, in the gaps and
 * padding of a `[data-drag-list]`, its item nearest the point vertically (so a point
 * below the last item means after it). Hidden items (no height) are skipped.
 */
export function dropTargetAt(x: number, y: number): Element | null {
	const el = document.elementFromPoint(x, y);
	if (!el || el.closest("[data-drag-id]")) return el;
	const list = el.closest("[data-drag-list]");
	if (!list) return el;
	let nearest: Element | null = null;
	let best = Number.POSITIVE_INFINITY;
	for (const item of list.querySelectorAll("[data-drag-id]")) {
		const r = item.getBoundingClientRect();
		if (r.height === 0) continue;
		const distance = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
		if (distance < best) {
			best = distance;
			nearest = item;
		}
	}
	return nearest ?? el;
}

/** Scroll step for a pointer at `pos` between `start` and `end`: faster nearer the edge. */
function edgeStep(pos: number, start: number, end: number): number {
	const depth = (d: number) => Math.ceil(Math.min(1, d / EDGE_PX) * MAX_SCROLL_STEP_PX);
	if (pos < start + EDGE_PX) return -depth(start + EDGE_PX - pos);
	if (pos > end - EDGE_PX) return depth(pos - (end - EDGE_PX));
	return 0;
}

/** Scroll whatever the pointer is near the edge of. True if anything moved. */
function autoScroll(x: number, y: number): boolean {
	let moved = false;
	for (
		let el = document.elementFromPoint(x, y);
		el && el !== document.body && el !== document.documentElement;
		el = el.parentElement
	) {
		const style = getComputedStyle(el);
		const r = el.getBoundingClientRect();
		if (/auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight) {
			const before = el.scrollTop;
			el.scrollTop += edgeStep(y, r.top, r.bottom);
			moved ||= el.scrollTop !== before;
		}
		if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth) {
			const before = el.scrollLeft;
			el.scrollLeft += edgeStep(x, r.left, r.right);
			moved ||= el.scrollLeft !== before;
		}
	}
	const dy = edgeStep(y, 0, window.innerHeight);
	if (dy) {
		const before = window.scrollY;
		window.scrollBy(0, dy);
		moved ||= window.scrollY !== before;
	}
	return moved;
}

/**
 * The click that ends a drag (the mouse button or finger lifting over a link) must not
 * open the issue. It arrives just after pointerup; the next pointerdown is a new gesture.
 */
function swallowNextClick() {
	const swallow = (ev: Event) => {
		ev.preventDefault();
		ev.stopPropagation();
		done();
	};
	const done = () => {
		clearTimeout(timer);
		window.removeEventListener("click", swallow, true);
		window.removeEventListener("pointerdown", done, true);
	};
	const timer = window.setTimeout(done, 500);
	window.addEventListener("click", swallow, true);
	window.addEventListener("pointerdown", done, true);
}

/** After a cancel with the button still down, swallow the click its release brings. */
function swallowClickOnRelease(pointerId: number, clickFollows: () => boolean) {
	const onUp = (ev: PointerEvent) => {
		if (ev.pointerId !== pointerId) return;
		done();
		if (clickFollows()) swallowNextClick();
	};
	const done = () => {
		window.removeEventListener("pointerup", onUp, true);
		window.removeEventListener("pointercancel", done, true);
		window.removeEventListener("pointerdown", done, true);
	};
	window.addEventListener("pointerup", onUp, true);
	window.addEventListener("pointercancel", done, true);
	window.addEventListener("pointerdown", done, true);
}
