import { elementBounds, normalizeLinear, sceneBounds, type Element, type Id } from "@opal/canvas-model";
import { dist, rotatePoint, type Pt } from "@opal/canvas-render";
import { fitText } from "./ops";

/** Resize and rotate maths for selections. */

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** A possibly rotated box: the unrotated rectangle plus rotation about its centre. */
export interface Frame {
	x: number;
	y: number;
	w: number;
	h: number;
	angle: number;
}

/** The frame the selection UI draws: the element's own for a lone box-like element, else the union box. */
export function frameOf(elements: readonly Element[]): Frame | null {
	if (elements.length === 0) return null;
	if (elements.length === 1) {
		const el = elements[0]!;
		if (el.type !== "connector" && el.type !== "freedraw")
			return { x: el.x, y: el.y, w: el.w, h: el.h, angle: el.angle };
	}
	const b = sceneBounds(elements);
	return b ? { ...b, angle: 0 } : null;
}

export function frameCenter(f: Frame): Pt {
	return [f.x + f.w / 2, f.y + f.h / 2];
}

/** Scene position of a handle (local box point rotated into the scene). */
export function handlePoint(f: Frame, h: Handle): Pt {
	const fx = h.includes("w") ? 0 : h.includes("e") ? f.w : f.w / 2;
	const fy = h.includes("n") ? 0 : h.includes("s") ? f.h : f.h / 2;
	return rotatePoint([f.x + fx, f.y + fy], frameCenter(f), f.angle);
}

/** Scene position of the rotation handle: above the top edge by `offset` scene units. */
export function rotateHandlePoint(f: Frame, offset: number): Pt {
	return rotatePoint([f.x + f.w / 2, f.y - offset], frameCenter(f), f.angle);
}

export function frameCorners(f: Frame): Pt[] {
	const c = frameCenter(f);
	return (
		[
			[f.x, f.y],
			[f.x + f.w, f.y],
			[f.x + f.w, f.y + f.h],
			[f.x, f.y + f.h],
		] as const
	).map((p) => rotatePoint(p, c, f.angle));
}

/** Handle (or "rotate") under a scene point; `px` is the pick radius in scene units. */
export function hitHandle(
	f: Frame,
	p: Pt,
	px: number,
	rotateOffset: number,
	allowRotate = true,
): Handle | "rotate" | null {
	if (allowRotate && dist(p, rotateHandlePoint(f, rotateOffset)) <= px) return "rotate";
	for (const h of HANDLES) if (dist(p, handlePoint(f, h)) <= px) return h;
	return null;
}

export function handleCursor(h: Handle | "rotate"): string {
	switch (h) {
		case "nw":
		case "se":
			return "nwse-resize";
		case "ne":
		case "sw":
			return "nesw-resize";
		case "n":
		case "s":
			return "ns-resize";
		case "e":
		case "w":
			return "ew-resize";
		case "rotate":
			return "grab";
	}
}

export interface ResizeOptions {
	/** Keep the aspect ratio (corner handles). */
	aspect?: boolean;
	/** Resize symmetrically about the centre. */
	fromCenter?: boolean;
	minSize?: number;
}

/**
 * New frame when `handle` is dragged to `pointer`. The opposite side (or centre) stays fixed in
 * the scene even when the frame is rotated, because the pointer is measured in the frame's own axes.
 */
export function resizeFrame(orig: Frame, handle: Handle, pointer: Pt, opts: ResizeOptions = {}): Frame {
	const min = opts.minSize ?? 4;
	const c = frameCenter(orig);
	const p = rotatePoint(pointer, c, -orig.angle);
	const px = p[0] - orig.x;
	const py = p[1] - orig.y;
	const sx = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
	const sy = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
	const fx = opts.fromCenter ? orig.w / 2 : sx === 1 ? 0 : sx === -1 ? orig.w : orig.w / 2;
	const fy = opts.fromCenter ? orig.h / 2 : sy === 1 ? 0 : sy === -1 ? orig.h : orig.h / 2;
	const k = opts.fromCenter ? 2 : 1;
	let w = sx ? Math.max(min, sx * (px - fx) * k) : orig.w;
	let h = sy ? Math.max(min, sy * (py - fy) * k) : orig.h;
	if (opts.aspect && sx && sy) {
		const s = Math.max(w / orig.w, h / orig.h);
		w = Math.max(min, orig.w * s);
		h = Math.max(min, orig.h * s);
	}
	const fnx = opts.fromCenter || sx === 0 ? w / 2 : sx === 1 ? 0 : w;
	const fny = opts.fromCenter || sy === 0 ? h / 2 : sy === 1 ? 0 : h;
	const fixed = rotatePoint([orig.x + fx, orig.y + fy], c, orig.angle);
	const off = rotatePoint([fnx - w / 2, fny - h / 2], [0, 0], orig.angle);
	const cx = fixed[0] - off[0];
	const cy = fixed[1] - off[1];
	return { x: cx - w / 2, y: cy - h / 2, w, h, angle: orig.angle };
}

/**
 * Patches that carry `els` from `from` to `to` (a scale about the frame origin, plus translation).
 * Text scales its font on corner drags and re-wraps on side drags; linear elements scale their points.
 */
export function applyFrameChange(
	els: readonly Element[],
	from: Frame,
	to: Frame,
	corner: boolean,
): Map<Id, Partial<Element>> {
	const sx = to.w / Math.max(from.w, 1e-6);
	const sy = to.h / Math.max(from.h, 1e-6);
	const out = new Map<Id, Partial<Element>>();
	if (els.length === 1 && els[0]!.type !== "connector" && els[0]!.type !== "freedraw") {
		const el = els[0]!;
		out.set(el.id, textAware(el, { x: to.x, y: to.y, w: to.w, h: to.h }, sx, sy, corner));
		return out;
	}
	for (const el of els) {
		if (el.type === "connector" || el.type === "freedraw") {
			const abs = el.points.map(
				([x, y]) => [to.x + (el.x + x - from.x) * sx, to.y + (el.y + y - from.y) * sy] as const,
			);
			out.set(el.id, normalizeLinear(abs));
		} else {
			const b = { x: to.x + (el.x - from.x) * sx, y: to.y + (el.y - from.y) * sy, w: el.w * sx, h: el.h * sy };
			out.set(el.id, textAware(el, b, sx, sy, corner));
		}
	}
	return out;
}

function textAware(
	el: Element,
	box: { x: number; y: number; w: number; h: number },
	sx: number,
	sy: number,
	corner: boolean,
): Partial<Element> {
	if (el.type !== "text") return box;
	if (corner) {
		const fontSize = Math.max(6, Math.round(el.style.fontSize * ((sx + sy) / 2) * 10) / 10);
		const style = { ...el.style, fontSize };
		const fit = fitText(el.text, style);
		return { x: box.x, y: box.y, style, autoSize: true, ...fit };
	}
	const fit = fitText(el.text, el.style, Math.max(20, box.w));
	return { x: box.x, y: box.y, w: Math.max(20, box.w), h: fit.h, autoSize: false };
}

/** Patches rotating `els` by `delta` radians about `center` (boxes rotate; linear elements rotate their points). */
export function rotateElements(els: readonly Element[], center: Pt, delta: number): Map<Id, Partial<Element>> {
	const out = new Map<Id, Partial<Element>>();
	for (const el of els) {
		if (el.type === "connector" || el.type === "freedraw") {
			const abs = el.points.map(([x, y]) => rotatePoint([el.x + x, el.y + y], center, delta));
			out.set(el.id, normalizeLinear(abs));
		} else {
			const c = rotatePoint([el.x + el.w / 2, el.y + el.h / 2], center, delta);
			out.set(el.id, { x: c[0] - el.w / 2, y: c[1] - el.h / 2, angle: el.angle + delta });
		}
	}
	return out;
}

/** Bounds of an element as the selection UI sees them. */
export function boundsFrame(el: Element): Frame {
	const b = elementBounds(el);
	return { ...b, angle: 0 };
}
