import { dist, pathLength, resample } from "./geom";
import type { Point } from "./types";

/**
 * Normalised input shared by every analyser. All coordinates are in SCREEN
 * pixels (input units multiplied by the viewport scale), so every threshold in
 * the package can be a plain pixel count.
 */
export interface Ink {
	/** Each stroke re-sampled at roughly equal arc-length spacing. */
	strokes: Point[][];
	/** Arc length of each re-sampled stroke. */
	lengths: number[];
	/** All re-sampled points; density is uniform per unit of ink length. */
	cloud: Point[];
	/** Flattened segments [ax, ay, bx, by, ...] of every stroke, for distance queries. */
	segs: Float64Array;
	length: number;
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
	/** Bounding-box diagonal. */
	diag: number;
}

/** Target number of re-sampled points over the whole drawing. */
const TARGET_POINTS = 110;

/**
 * Scale the strokes to screen pixels, drop degenerate ones and re-sample.
 * Returns null when there is no usable ink.
 */
export function prepareInk(strokes: readonly (readonly Point[])[], scale: number): Ink | null {
	const scaled: Point[][] = [];
	let total = 0;
	for (const stroke of strokes) {
		const pts: Point[] = [];
		for (const p of stroke) {
			const x = p[0] * scale;
			const y = p[1] * scale;
			if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
			const last = pts[pts.length - 1];
			if (last && last[0] === x && last[1] === y) continue;
			pts.push([x, y]);
		}
		if (pts.length < 2) continue;
		const len = pathLength(pts);
		if (len <= 0) continue;
		scaled.push(pts);
		total += len;
	}
	if (scaled.length === 0) return null;

	const spacing = Math.max(1.5, total / TARGET_POINTS);
	const out: Point[][] = [];
	const lengths: number[] = [];
	const cloud: Point[] = [];
	let length = 0;
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	let segCount = 0;
	for (const pts of scaled) {
		// Short strokes (arrow barbs) still need enough samples to be measured.
		const rs = resample(pts, Math.min(spacing, pathLength(pts) / 8));
		out.push(rs);
		const len = pathLength(rs);
		lengths.push(len);
		length += len;
		segCount += rs.length - 1;
		for (const p of rs) {
			cloud.push(p);
			if (p[0] < minX) minX = p[0];
			if (p[0] > maxX) maxX = p[0];
			if (p[1] < minY) minY = p[1];
			if (p[1] > maxY) maxY = p[1];
		}
	}
	const segs = new Float64Array(segCount * 4);
	let o = 0;
	for (const rs of out) {
		for (let i = 1; i < rs.length; i++) {
			const a = rs[i - 1]!;
			const b = rs[i]!;
			segs[o++] = a[0];
			segs[o++] = a[1];
			segs[o++] = b[0];
			segs[o++] = b[1];
		}
	}
	return {
		strokes: out,
		lengths,
		cloud,
		segs,
		length,
		minX,
		minY,
		maxX,
		maxY,
		diag: dist([minX, minY], [maxX, maxY]),
	};
}
