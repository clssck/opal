/** Small 2D helpers shared by geometry, hit-testing and the editor. Points are `[x, y]` tuples. */

export type Pt = readonly [x: number, y: number];

export function dist(a: Pt, b: Pt): number {
	return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

export function clamp(v: number, lo: number, hi: number): number {
	return v < lo ? lo : v > hi ? hi : v;
}

export function rotatePoint(p: Pt, center: Pt, angle: number): Pt {
	if (angle === 0) return p;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	const dx = p[0] - center[0];
	const dy = p[1] - center[1];
	return [center[0] + dx * cos - dy * sin, center[1] + dx * sin + dy * cos];
}

/** Closest point to `p` on segment `a`-`b`. */
export function closestOnSegment(p: Pt, a: Pt, b: Pt): Pt {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const len2 = dx * dx + dy * dy;
	if (len2 === 0) return a;
	const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2, 0, 1);
	return [a[0] + dx * t, a[1] + dy * t];
}

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
	return dist(p, closestOnSegment(p, a, b));
}

/** Smallest distance from `p` to a polyline (or polygon when `closed`). */
export function distToPolyline(p: Pt, pts: readonly Pt[], closed = false): number {
	let best = Infinity;
	const n = pts.length;
	if (n === 0) return best;
	if (n === 1) return dist(p, pts[0]!);
	const last = closed ? n : n - 1;
	for (let i = 0; i < last; i++) {
		const d = distToSegment(p, pts[i]!, pts[(i + 1) % n]!);
		if (d < best) best = d;
	}
	return best;
}

/** Even-odd point-in-polygon test. */
export function pointInPolygon(p: Pt, poly: readonly Pt[]): boolean {
	let inside = false;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const a = poly[i]!;
		const b = poly[j]!;
		if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
	}
	return inside;
}

export interface Hit2 {
	point: Pt;
	/** Position along `a`-`b`, 0..1. */
	t: number;
}

/** Intersection of segments a-b and c-d, or null when they do not cross. */
export function segmentIntersection(a: Pt, b: Pt, c: Pt, d: Pt): Hit2 | null {
	const rx = b[0] - a[0];
	const ry = b[1] - a[1];
	const sx = d[0] - c[0];
	const sy = d[1] - c[1];
	const denom = rx * sy - ry * sx;
	if (Math.abs(denom) < 1e-12) return null;
	const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / denom;
	const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / denom;
	if (t < 0 || t > 1 || u < 0 || u > 1) return null;
	return { point: [a[0] + rx * t, a[1] + ry * t], t };
}

/**
 * Crossings of segment a-b with a closed polygon, ordered by `t`. Used to find where a connector
 * leaves a shape's outline.
 */
export function segmentPolygonHits(a: Pt, b: Pt, poly: readonly Pt[]): Hit2[] {
	const hits: Hit2[] = [];
	for (let i = 0; i < poly.length; i++) {
		const h = segmentIntersection(a, b, poly[i]!, poly[(i + 1) % poly.length]!);
		if (h) hits.push(h);
	}
	return hits.sort((p, q) => p.t - q.t);
}

/** Closest point on a closed polygon outline. */
export function closestOnPolygon(p: Pt, poly: readonly Pt[]): Pt {
	let best: Pt = poly[0] ?? p;
	let bestD = Infinity;
	for (let i = 0; i < poly.length; i++) {
		const c = closestOnSegment(p, poly[i]!, poly[(i + 1) % poly.length]!);
		const d = dist(p, c);
		if (d < bestD) {
			bestD = d;
			best = c;
		}
	}
	return best;
}

export function normalize(v: Pt): Pt {
	const l = Math.hypot(v[0], v[1]);
	return l === 0 ? [0, 0] : [v[0] / l, v[1] / l];
}

export function polylineLength(pts: readonly Pt[]): number {
	let len = 0;
	for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1]!, pts[i]!);
	return len;
}

/** Point at arc-length fraction `t` along a polyline, plus the unit tangent there. */
export function pointAlong(pts: readonly Pt[], t: number): { point: Pt; tangent: Pt } {
	const total = polylineLength(pts);
	let target = total * clamp(t, 0, 1);
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		const seg = dist(a, b);
		if (target <= seg || i === pts.length - 1) {
			const k = seg === 0 ? 0 : target / seg;
			return { point: [lerp(a[0], b[0], k), lerp(a[1], b[1], k)], tangent: normalize([b[0] - a[0], b[1] - a[1]]) };
		}
		target -= seg;
	}
	return { point: pts[0] ?? [0, 0], tangent: [1, 0] };
}

export function boundsOfPoints(pts: readonly Pt[]): { x: number; y: number; w: number; h: number } {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const [x, y] of pts) {
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	}
	if (minX === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
	return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
