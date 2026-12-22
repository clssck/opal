import { elementBounds, type Box, type Element, type Id } from "@opal/canvas-model";
import type { OverlayItem, Pt } from "@opal/canvas-render";

/** A guide line to draw while snapping: `axis: "x"` is a vertical line at x = `at`. */
export interface Guide {
	axis: "x" | "y";
	at: number;
	from: number;
	to: number;
}

export function snapToGrid(v: number, size: number): number {
	return Math.round(v / size) * size;
}

export interface SnapResult {
	dx: number;
	dy: number;
	guides: Guide[];
}

function stops(lo: number, size: number): number[] {
	return [lo, lo + size / 2, lo + size];
}

/**
 * Offset that aligns the moving box's edges or centres with those of nearby boxes, if any lies
 * within `tol` scene units on that axis. Axes are independent. Guides span both aligned boxes.
 */
export function snapBox(moving: Box, targets: readonly Box[], tol: number): SnapResult {
	let bestX: { d: number; at: number } | null = null;
	let bestY: { d: number; at: number } | null = null;
	const mx = stops(moving.x, moving.w);
	const my = stops(moving.y, moving.h);
	for (const t of targets) {
		for (const tx of stops(t.x, t.w)) {
			for (const x of mx) {
				const d = tx - x;
				if (Math.abs(d) <= tol && (!bestX || Math.abs(d) < Math.abs(bestX.d))) bestX = { d, at: tx };
			}
		}
		for (const ty of stops(t.y, t.h)) {
			for (const y of my) {
				const d = ty - y;
				if (Math.abs(d) <= tol && (!bestY || Math.abs(d) < Math.abs(bestY.d))) bestY = { d, at: ty };
			}
		}
	}
	const dx = bestX?.d ?? 0;
	const dy = bestY?.d ?? 0;
	const snapped: Box = { x: moving.x + dx, y: moving.y + dy, w: moving.w, h: moving.h };
	const guides: Guide[] = [];
	for (const t of targets) {
		if (bestX) {
			for (const tx of stops(t.x, t.w)) {
				if (Math.abs(tx - bestX.at) < 0.01) {
					guides.push({
						axis: "x",
						at: tx,
						from: Math.min(snapped.y, t.y),
						to: Math.max(snapped.y + snapped.h, t.y + t.h),
					});
				}
			}
		}
		if (bestY) {
			for (const ty of stops(t.y, t.h)) {
				if (Math.abs(ty - bestY.at) < 0.01) {
					guides.push({
						axis: "y",
						at: ty,
						from: Math.min(snapped.x, t.x),
						to: Math.max(snapped.x + snapped.w, t.x + t.w),
					});
				}
			}
		}
	}
	return { dx, dy, guides };
}

/** Snap a single point (a resize handle, a connector end) to nearby box edges and centres. */
export function snapPoint(p: Pt, targets: readonly Box[], tol: number): { point: Pt; guides: Guide[] } {
	const r = snapBox({ x: p[0], y: p[1], w: 0, h: 0 }, targets, tol);
	return { point: [p[0] + r.dx, p[1] + r.dy], guides: r.guides };
}

/** What snapping looks at: the scene's elements, the visible area, the grid (or null) and the tolerance in scene units. */
export interface SnapContext {
	elements: readonly Element[];
	/** Scene-space area; elements entirely outside it are not snap targets. */
	view: Box;
	grid: number | null;
	tol: number;
}

const MAX_SNAP_TARGETS = 400;

/** Boxes of elements in view that moving things can snap to (connectors and ink never are). */
export function snapTargetBoxes(ctx: SnapContext, exclude: ReadonlySet<Id>): Box[] {
	const { view } = ctx;
	const out: Box[] = [];
	for (const el of ctx.elements) {
		if (exclude.has(el.id) || el.type === "connector" || el.type === "freedraw") continue;
		const b = elementBounds(el);
		if (b.x > view.x + view.w || b.x + b.w < view.x || b.y > view.y + view.h || b.y + b.h < view.y) continue;
		out.push(b);
		if (out.length >= MAX_SNAP_TARGETS) break;
	}
	return out;
}

/** Offset snapping a moving box to the grid, or to other elements' edges and centres. `off` disables it. */
export function snapMoveIn(ctx: SnapContext, box: Box, exclude: ReadonlySet<Id>, off: boolean): SnapResult {
	if (off) return { dx: 0, dy: 0, guides: [] };
	if (ctx.grid) return { dx: snapToGrid(box.x, ctx.grid) - box.x, dy: snapToGrid(box.y, ctx.grid) - box.y, guides: [] };
	return snapBox(box, snapTargetBoxes(ctx, exclude), ctx.tol);
}

/** Snap a point (shape corner, connector end) to the grid or element edges and centres. */
export function snapPointIn(
	ctx: SnapContext,
	p: Pt,
	exclude: ReadonlySet<Id>,
	off: boolean,
): { point: Pt; guides: Guide[] } {
	if (off) return { point: p, guides: [] };
	if (ctx.grid) return { point: [snapToGrid(p[0], ctx.grid), snapToGrid(p[1], ctx.grid)], guides: [] };
	return snapPoint(p, snapTargetBoxes(ctx, exclude), ctx.tol);
}

export function guidesToOverlay(guides: readonly Guide[]): OverlayItem[] {
	return guides.map((g) =>
		g.axis === "x"
			? { kind: "line", x1: g.at, y1: g.from, x2: g.at, y2: g.to, stroke: "#ff5d8f", width: 1 }
			: { kind: "line", x1: g.from, y1: g.at, x2: g.to, y2: g.at, stroke: "#ff5d8f", width: 1 },
	);
}
