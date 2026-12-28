import { elementBounds, type Box, type Element, type ShapeElement } from "@opal/canvas-model";
import {
	boxContains,
	boxesIntersect,
	connectorLabelAnchor,
	connectorScenePath,
	imageLabelRect,
	sceneToLocal,
	shapeLabelRect,
	shapePolygon,
} from "./geometry";
import { distToPolyline, pointInPolygon, type Pt } from "./math";
import { layoutText } from "./text";

/**
 * Hit-testing in scene coordinates. Independent of the drawing backend: it works from element
 * geometry and text layout only. `tol` is the pick radius in scene units (callers pass
 * `pixels / zoom`).
 */

function isFilled(el: Element): boolean {
	return el.style.fill !== "transparent" && el.style.fillStyle !== "none";
}

function inRect(p: Pt, x: number, y: number, w: number, h: number, pad = 0): boolean {
	return p[0] >= x - pad && p[0] <= x + w + pad && p[1] >= y - pad && p[1] <= y + h + pad;
}

function hitShape(el: ShapeElement, local: Pt, tol: number): boolean {
	const poly = shapePolygon(el.shape, el.w, el.h);
	if (isFilled(el) && pointInPolygon(local, poly)) return true;
	if (distToPolyline(local, poly, true) <= tol + el.style.strokeWidth / 2) return true;
	if (el.label?.text) {
		const r = shapeLabelRect(el.shape, el.w, el.h);
		const lay = layoutText(el.label.text, {
			family: el.style.fontFamily,
			size: el.style.fontSize,
			wrapWidth: r.w,
			slack: el.shape !== "note",
		});
		const w = lay.width;
		const cx = r.x + r.w / 2;
		const cy = r.y + r.h / 2;
		if (inRect(local, cx - w / 2, cy - lay.height / 2, w, lay.height, 2)) return true;
	}
	return false;
}

/** True when scene point (x, y) picks `el`. */
export function hitElement(el: Element, x: number, y: number, tol: number): boolean {
	const p: Pt = [x, y];
	switch (el.type) {
		case "connector": {
			if (distToPolyline(p, connectorScenePath(el)) <= tol + el.style.strokeWidth / 2) return true;
			if (el.label?.text) {
				const { point } = connectorLabelAnchor(el);
				const lay = layoutText(el.label.text, { family: el.style.fontFamily, size: el.style.fontSize, wrapWidth: 200 });
				return inRect(p, point[0] - lay.width / 2, point[1] - lay.height / 2, lay.width, lay.height, 4);
			}
			return false;
		}
		case "freedraw": {
			const abs = el.points.map(([px, py]) => [el.x + px, el.y + py] as const);
			return distToPolyline(p, abs) <= tol + el.style.strokeWidth * 1.25 + 0.5;
		}
		case "shape":
			return hitShape(el, sceneToLocal(el, x, y), tol);
		case "text":
		case "table":
			return inRect(sceneToLocal(el, x, y), 0, 0, el.w, el.h, tol);
		case "image": {
			const l = sceneToLocal(el, x, y);
			if (inRect(l, 0, 0, el.w, el.h, tol)) return true;
			if (el.label?.text) {
				const r = imageLabelRect(el);
				return inRect(l, r.x, r.y, r.w, r.h);
			}
			return false;
		}
		case "frame": {
			const l = sceneToLocal(el, x, y);
			const edge = Math.min(Math.abs(l[0]), Math.abs(l[0] - el.w), Math.abs(l[1]), Math.abs(l[1] - el.h));
			if (inRect(l, 0, 0, el.w, el.h, tol) && edge <= tol + 2) return true;
			// The frame title sits above the top-left corner and is a drag handle.
			return el.name !== "" && inRect(l, 0, -28, Math.min(el.w, 240), 28);
		}
	}
}

/** Candidate pick: unlocked (unless asked), near enough by bounds, and hit by its geometry. */
function picks(el: Element, x: number, y: number, tol: number, includeLocked: boolean): boolean {
	if (el.locked && !includeLocked) return false;
	const b = elementBounds(el);
	const pad = tol + el.style.strokeWidth + (el.type === "connector" ? 60 : 0) + (el.type === "frame" ? 32 : 0);
	if (x < b.x - pad || x > b.x + b.w + pad || y < b.y - pad || y > b.y + b.h + pad) return false;
	return hitElement(el, x, y, tol);
}

/**
 * Elements under the point, topmost first. Locked elements are skipped unless `includeLocked`. Frames come after
 * every other element: a frame is only an outline and a title, so whatever shows through or over its border or
 * title is what the pointer is on, whatever the stacking order.
 */
export function elementsAt(
	elements: readonly Element[],
	x: number,
	y: number,
	tol: number,
	includeLocked = false,
): Element[] {
	const out: Element[] = [];
	const frames: Element[] = [];
	for (let i = elements.length - 1; i >= 0; i--) {
		const el = elements[i]!;
		if (picks(el, x, y, tol, includeLocked)) (el.type === "frame" ? frames : out).push(el);
	}
	return out.concat(frames);
}

/** The element a click at the point picks: the first of `elementsAt`. */
export function topElementAt(
	elements: readonly Element[],
	x: number,
	y: number,
	tol: number,
	includeLocked = false,
): Element | undefined {
	let frame: Element | undefined;
	for (let i = elements.length - 1; i >= 0; i--) {
		const el = elements[i]!;
		if (!picks(el, x, y, tol, includeLocked)) continue;
		if (el.type !== "frame") return el;
		frame ??= el;
	}
	return frame;
}

/** Elements inside (`contain`) or touching (`intersect`) a marquee box. */
export function elementsInBox(
	elements: readonly Element[],
	box: Box,
	mode: "contain" | "intersect" = "contain",
): Element[] {
	return elements.filter((el) => {
		if (el.locked) return false;
		const b = elementBounds(el);
		return mode === "contain" ? boxContains(box, b) : boxesIntersect(box, b);
	});
}
