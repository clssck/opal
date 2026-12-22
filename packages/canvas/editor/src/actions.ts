import { elementBounds, newId, sceneBounds, type Box, type Element, type Id } from "@opal/canvas-model";
import { patchElement } from "./store";

/**
 * Pure element-list transforms behind the editor commands. Each takes the current list and the
 * selected ids and returns a new list (or the same list when nothing changes); the editor wraps
 * them in history transactions.
 */

export type Align = "left" | "center" | "right" | "top" | "middle" | "bottom";
export type ZOrder = "front" | "back" | "forward" | "backward";

function shift(el: Element, dx: number, dy: number): Element {
	return patchElement(el, { x: el.x + dx, y: el.y + dy });
}

/** Add one new group id to every selected element (outermost position). */
export function groupElements(elements: Element[], ids: ReadonlySet<Id>): Element[] {
	if (ids.size < 2) return elements;
	const gid = newId();
	return elements.map((e) => (ids.has(e.id) ? patchElement(e, { groupIds: [...e.groupIds, gid] }) : e));
}

/** Remove the outermost group of every selected element. */
export function ungroupElements(elements: Element[], ids: ReadonlySet<Id>): Element[] {
	let changed = false;
	const next = elements.map((e) => {
		if (!ids.has(e.id) || e.groupIds.length === 0) return e;
		changed = true;
		return patchElement(e, { groupIds: e.groupIds.slice(0, -1) });
	});
	return changed ? next : elements;
}

export function reorder(elements: Element[], ids: ReadonlySet<Id>, how: ZOrder): Element[] {
	const picked = elements.filter((e) => ids.has(e.id));
	if (picked.length === 0 || picked.length === elements.length) return elements;
	if (how === "front") return [...elements.filter((e) => !ids.has(e.id)), ...picked];
	if (how === "back") return [...picked, ...elements.filter((e) => !ids.has(e.id))];
	const out = elements.slice();
	if (how === "forward") {
		for (let i = out.length - 2; i >= 0; i--) {
			if (ids.has(out[i]!.id) && !ids.has(out[i + 1]!.id)) [out[i], out[i + 1]] = [out[i + 1]!, out[i]!];
		}
	} else {
		for (let i = 1; i < out.length; i++) {
			if (ids.has(out[i]!.id) && !ids.has(out[i - 1]!.id)) [out[i], out[i - 1]] = [out[i - 1]!, out[i]!];
		}
	}
	return out.every((e, i) => e === elements[i]) ? elements : out;
}

export function alignElements(elements: Element[], ids: ReadonlySet<Id>, how: Align): Element[] {
	const picked = elements.filter((e) => ids.has(e.id));
	const box = sceneBounds(picked);
	if (picked.length < 2 || !box) return elements;
	return elements.map((e) => {
		if (!ids.has(e.id)) return e;
		const b = elementBounds(e);
		let dx = 0;
		let dy = 0;
		if (how === "left") dx = box.x - b.x;
		else if (how === "right") dx = box.x + box.w - (b.x + b.w);
		else if (how === "center") dx = box.x + box.w / 2 - (b.x + b.w / 2);
		else if (how === "top") dy = box.y - b.y;
		else if (how === "bottom") dy = box.y + box.h - (b.y + b.h);
		else dy = box.y + box.h / 2 - (b.y + b.h / 2);
		return dx === 0 && dy === 0 ? e : shift(e, dx, dy);
	});
}

/** Space three or more elements evenly along an axis, keeping the outermost two where they are. */
export function distributeElements(
	elements: Element[],
	ids: ReadonlySet<Id>,
	axis: "horizontal" | "vertical",
): Element[] {
	const horizontal = axis === "horizontal";
	const items = elements
		.filter((e) => ids.has(e.id))
		.map((e) => ({ e, b: elementBounds(e) }))
		.sort((p, q) => (horizontal ? p.b.x - q.b.x : p.b.y - q.b.y));
	if (items.length < 3) return elements;
	const first = items[0]!.b;
	const last = items[items.length - 1]!.b;
	const span = horizontal ? last.x + last.w - first.x : last.y + last.h - first.y;
	const sizes = items.reduce((s, i) => s + (horizontal ? i.b.w : i.b.h), 0);
	const gap = (span - sizes) / (items.length - 1);
	const moves = new Map<Id, number>();
	let cursor = horizontal ? first.x : first.y;
	for (const { e, b } of items) {
		moves.set(e.id, cursor - (horizontal ? b.x : b.y));
		cursor += (horizontal ? b.w : b.h) + gap;
	}
	return elements.map((e) => {
		const d = moves.get(e.id);
		if (!d) return e;
		return horizontal ? shift(e, d, 0) : shift(e, 0, d);
	});
}

export function setLocked(elements: Element[], ids: ReadonlySet<Id>, locked: boolean): Element[] {
	return elements.map((e) => (ids.has(e.id) && e.locked !== locked ? patchElement(e, { locked }) : e));
}

/** Remove elements and the bindings and frame links that pointed at them. */
export function deleteElements(elements: Element[], ids: ReadonlySet<Id>): Element[] {
	if (ids.size === 0) return elements;
	return elements
		.filter((e) => !ids.has(e.id))
		.map((e) => {
			if (e.type === "connector" && ((e.start && ids.has(e.start.elementId)) || (e.end && ids.has(e.end.elementId)))) {
				return patchElement(e, {
					frameId: e.frameId && ids.has(e.frameId) ? undefined : e.frameId,
					start: e.start && ids.has(e.start.elementId) ? undefined : e.start,
					end: e.end && ids.has(e.end.elementId) ? undefined : e.end,
				});
			}
			if (e.frameId && ids.has(e.frameId)) return patchElement(e, { frameId: undefined });
			return e;
		});
}

/** The frame that should own an element: the topmost frame containing its centre. */
export function frameFor(elements: readonly Element[], el: Element): Id | undefined {
	if (el.type === "frame") return undefined;
	const b = elementBounds(el);
	const cx = b.x + b.w / 2;
	const cy = b.y + b.h / 2;
	for (let i = elements.length - 1; i >= 0; i--) {
		const f = elements[i]!;
		if (f.type === "frame" && cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h) return f.id;
	}
	return undefined;
}

/** `el` as a child of the topmost frame that contains its centre, for an element created inside a frame. An element that has a frame already, and frames themselves, are returned as they are. */
export function inFrame<E extends Element>(elements: readonly Element[], el: E): E {
	if (el.frameId !== undefined || el.type === "frame") return el;
	const frameId = frameFor(elements, el);
	return frameId === undefined ? el : patchElement(el, { frameId } as Partial<E>);
}

/** Re-evaluate frame membership for `ids` after they moved or a frame changed size. */
export function reassignFrames(elements: Element[], ids: ReadonlySet<Id>): Element[] {
	let changed = false;
	const next = elements.map((e) => {
		if (!ids.has(e.id) || e.type === "frame") return e;
		const f = frameFor(elements, e);
		if (f === e.frameId) return e;
		changed = true;
		return patchElement(e, { frameId: f });
	});
	return changed ? next : elements;
}

export function selectionBox(elements: readonly Element[], ids: ReadonlySet<Id>): Box | null {
	return sceneBounds(elements.filter((e) => ids.has(e.id)));
}
