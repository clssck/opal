import type { Box, Point } from "./types";

/** Radians per degree. */
export const DEG = Math.PI / 180;

export function dist(a: Point, b: Point): number {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	return Math.sqrt(dx * dx + dy * dy);
}

export function pathLength(pts: readonly Point[]): number {
	let len = 0;
	for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1]!, pts[i]!);
	return len;
}

/** Hermite smoothstep: 0 at/below `lo`, 1 at/above `hi`. */
export function smooth(x: number, lo: number, hi: number): number {
	if (x <= lo) return 0;
	if (x >= hi) return 1;
	const t = (x - lo) / (hi - lo);
	return t * t * (3 - 2 * t);
}

/** 1 at/below `lo`, 0 at/above `hi`. */
export function falloff(x: number, lo: number, hi: number): number {
	return 1 - smooth(x, lo, hi);
}

/**
 * Re-sample a polyline at equal arc-length steps ($1 recognizer style). The
 * first and last input points are always kept, so the result never loses the
 * stroke's true extremities.
 */
export function resample(pts: readonly Point[], spacing: number): Point[] {
	const first = pts[0]!;
	const out: Point[] = [first];
	let prev: Point = first;
	let acc = 0;
	for (let i = 1; i < pts.length; i++) {
		const cur = pts[i]!;
		let d = dist(prev, cur);
		while (d > 0 && acc + d >= spacing) {
			const t = (spacing - acc) / d;
			const q: Point = [prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])];
			out.push(q);
			prev = q;
			d = dist(prev, cur);
			acc = 0;
		}
		acc += d;
		prev = cur;
	}
	const last = pts[pts.length - 1]!;
	if (out.length > 1 && dist(out[out.length - 1]!, last) < spacing * 0.25) {
		out[out.length - 1] = last;
	} else {
		out.push(last);
	}
	return out;
}

export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
	const dx = bx - ax;
	const dy = by - ay;
	const l2 = dx * dx + dy * dy;
	let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
	if (t < 0) t = 0;
	else if (t > 1) t = 1;
	const ex = ax + t * dx - px;
	const ey = ay + t * dy - py;
	return Math.sqrt(ex * ex + ey * ey);
}

/** Distance from a point to the nearest edge of a polyline (closed adds the wrap edge). */
export function distToPolyline(p: Point, poly: readonly Point[], closed: boolean): number {
	const n = poly.length;
	let best = Infinity;
	const edges = closed ? n : n - 1;
	for (let i = 0; i < edges; i++) {
		const a = poly[i]!;
		const b = poly[(i + 1) % n]!;
		const d = distToSegment(p[0], p[1], a[0], a[1], b[0], b[1]);
		if (d < best) best = d;
	}
	return best;
}

/** Mean of the smallest `keep` fraction of `values` (sorts in place). */
export function trimmedMean(values: number[], keep: number): number {
	const n = values.length;
	if (n === 0) return 0;
	values.sort((a, b) => a - b);
	const m = Math.max(1, Math.ceil(n * keep));
	let sum = 0;
	for (let i = 0; i < m; i++) sum += values[i]!;
	return sum / m;
}

/** Andrew's monotone chain. Returns hull vertices in a consistent cyclic order (no repeated first point). */
export function convexHull(points: readonly Point[]): Point[] {
	const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const n = pts.length;
	if (n < 3) return pts;
	const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
	const hull: Point[] = [];
	for (let i = 0; i < n; i++) {
		while (hull.length >= 2 && cross(hull[hull.length - 2]!, hull[hull.length - 1]!, pts[i]!) <= 0) {
			hull.pop();
		}
		hull.push(pts[i]!);
	}
	const lowerLen = hull.length + 1;
	for (let i = n - 2; i >= 0; i--) {
		while (hull.length >= lowerLen && cross(hull[hull.length - 2]!, hull[hull.length - 1]!, pts[i]!) <= 0) {
			hull.pop();
		}
		hull.push(pts[i]!);
	}
	hull.pop();
	return hull;
}

export interface Line {
	/** A point on the line (the centroid of the fitted points). */
	cx: number;
	cy: number;
	/** Unit direction. */
	ux: number;
	uy: number;
}

/** Total-least-squares line through `pts` (all of them, or the given index list). */
export function fitLine(pts: readonly Point[], idx?: readonly number[]): Line {
	const n = idx ? idx.length : pts.length;
	let mx = 0;
	let my = 0;
	for (let k = 0; k < n; k++) {
		const p = pts[idx ? idx[k]! : k]!;
		mx += p[0];
		my += p[1];
	}
	mx /= n;
	my /= n;
	let sxx = 0;
	let sxy = 0;
	let syy = 0;
	for (let k = 0; k < n; k++) {
		const p = pts[idx ? idx[k]! : k]!;
		const dx = p[0] - mx;
		const dy = p[1] - my;
		sxx += dx * dx;
		sxy += dx * dy;
		syy += dy * dy;
	}
	const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
	return { cx: mx, cy: my, ux: Math.cos(theta), uy: Math.sin(theta) };
}

export function lineDist(l: Line, p: Point): number {
	return Math.abs((p[0] - l.cx) * l.uy - (p[1] - l.cy) * l.ux);
}

export function projectOnLine(l: Line, p: Point): Point {
	const t = (p[0] - l.cx) * l.ux + (p[1] - l.cy) * l.uy;
	return [l.cx + t * l.ux, l.cy + t * l.uy];
}

/** Intersection of two lines, or null when they are within ~3 degrees of parallel. */
export function intersectLines(a: Line, b: Line): Point | null {
	const cross = a.ux * b.uy - a.uy * b.ux;
	if (Math.abs(cross) < 0.05) return null;
	const t = ((b.cx - a.cx) * b.uy - (b.cy - a.cy) * b.ux) / cross;
	return [a.cx + t * a.ux, a.cy + t * a.uy];
}

export interface OrientedRect {
	cx: number;
	cy: number;
	/** Extent along the direction `angle`. */
	w: number;
	/** Extent perpendicular to it. */
	h: number;
	angle: number;
}

/** Minimum-area enclosing rectangle of a convex polygon (one candidate per hull edge). */
export function minAreaRect(hull: readonly Point[]): OrientedRect | null {
	const n = hull.length;
	if (n < 3) return null;
	let best: OrientedRect | null = null;
	let bestArea = Infinity;
	for (let i = 0; i < n; i++) {
		const a = hull[i]!;
		const b = hull[(i + 1) % n]!;
		const ex = b[0] - a[0];
		const ey = b[1] - a[1];
		const len = Math.sqrt(ex * ex + ey * ey);
		if (len === 0) continue;
		const ux = ex / len;
		const uy = ey / len;
		let minU = Infinity;
		let maxU = -Infinity;
		let minV = Infinity;
		let maxV = -Infinity;
		for (let k = 0; k < n; k++) {
			const p = hull[k]!;
			const u = p[0] * ux + p[1] * uy;
			const v = -p[0] * uy + p[1] * ux;
			if (u < minU) minU = u;
			if (u > maxU) maxU = u;
			if (v < minV) minV = v;
			if (v > maxV) maxV = v;
		}
		const area = (maxU - minU) * (maxV - minV);
		if (area < bestArea) {
			bestArea = area;
			const mu = (minU + maxU) / 2;
			const mv = (minV + maxV) / 2;
			best = {
				cx: mu * ux - mv * uy,
				cy: mu * uy + mv * ux,
				w: maxU - minU,
				h: maxV - minV,
				angle: Math.atan2(uy, ux),
			};
		}
	}
	return best;
}

/**
 * Convert a centre + extents + rotation to the public {@link Box}, folding the
 * angle into (-π/4, π/4] by swapping w/h per quarter turn (valid for shapes
 * with 90° symmetry: rectangle, ellipse, diamond).
 */
export function quarterTurnBox(cx: number, cy: number, w: number, h: number, angle: number): Box {
	const quarter = Math.PI / 2;
	let turns = Math.round(angle / quarter);
	let a = angle - turns * quarter;
	if (a <= -Math.PI / 4) {
		a += quarter;
		turns -= 1;
	}
	if (turns % 2 !== 0) [w, h] = [h, w];
	return { x: cx - w / 2, y: cy - h / 2, w, h, angle: a };
}
