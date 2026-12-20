/**
 * Orthogonal connector routing.
 *
 * The approach follows Excalidraw's elbow arrows (MIT License, Copyright (c) 2020 Excalidraw):
 * each bound end leaves its shape perpendicular to the side it attaches to, the route is searched
 * on a sparse grid built from the padded boxes of the bound shapes, and bends are penalised so the
 * result has as few corners as possible. This implementation is written for Mewdraw's model: the
 * search state is (grid node, direction) and the cost is length plus a fixed price per bend.
 */
import type { Box } from "@opal/canvas-model";
import type { Pt } from "@opal/canvas-render";

export type Dir = readonly [dx: -1 | 0 | 1, dy: -1 | 0 | 1];

export const UP: Dir = [0, -1];
export const DOWN: Dir = [0, 1];
export const LEFT: Dir = [-1, 0];
export const RIGHT: Dir = [1, 0];
const DIRS: readonly Dir[] = [UP, RIGHT, DOWN, LEFT];

export interface ElbowEnd {
	/** The point the connector touches (already on the shape outline plus gap). */
	point: Pt;
	/** Unit axis direction in which the route leaves the shape; null for a free end. */
	heading: Dir | null;
	/** Bound shape's bounds, treated as an obstacle; null for a free end. */
	box: Box | null;
}

export interface ElbowOptions {
	/** Distance travelled straight out of a bound shape before the first turn. Default 20. */
	pad?: number;
	/** Cost added per bend. Default 40. */
	bendCost?: number;
}

const same = (a: Dir, b: Dir) => a[0] === b[0] && a[1] === b[1];
const opposite = (a: Dir, b: Dir) => a[0] === -b[0] && a[1] === -b[1];

/** The axis direction best describing where `to` lies relative to `from`. */
export function dominantDir(from: Pt, to: Pt): Dir {
	const dx = to[0] - from[0];
	const dy = to[1] - from[1];
	return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? RIGHT : LEFT) : dy >= 0 ? DOWN : UP;
}

function inflate(b: Box, by: number): Box {
	return { x: b.x - by, y: b.y - by, w: b.w + by * 2, h: b.h + by * 2 };
}

function strictlyInside(b: Box, x: number, y: number): boolean {
	return x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h;
}

/**
 * Route from `start` to `end` using only horizontal and vertical segments. Returns absolute
 * points including both ends, with collinear points removed.
 */
export function routeElbow(start: ElbowEnd, end: ElbowEnd, opts: ElbowOptions = {}): Pt[] {
	const pad = opts.pad ?? 20;
	const bendCost = opts.bendCost ?? 40;
	const sHeading = start.heading ?? dominantDir(start.point, end.point);
	const eHeading = end.heading ?? dominantDir(end.point, start.point);
	const s2: Pt = start.heading ? [start.point[0] + sHeading[0] * pad, start.point[1] + sHeading[1] * pad] : start.point;
	const e2: Pt = end.heading ? [end.point[0] + eHeading[0] * pad, end.point[1] + eHeading[1] * pad] : end.point;

	const obstacles: Box[] = [];
	if (start.box) obstacles.push(inflate(start.box, pad * 0.75));
	if (end.box) obstacles.push(inflate(end.box, pad * 0.75));

	const xs = new Set<number>([s2[0], e2[0], start.point[0], end.point[0]]);
	const ys = new Set<number>([s2[1], e2[1], start.point[1], end.point[1]]);
	for (const o of obstacles) {
		xs.add(o.x).add(o.x + o.w);
		ys.add(o.y).add(o.y + o.h);
	}
	if (obstacles.length === 2) {
		const [a, b] = obstacles as [Box, Box];
		xs.add(
			a.x + a.w < b.x
				? (a.x + a.w + b.x) / 2
				: b.x + b.w < a.x
					? (b.x + b.w + a.x) / 2
					: (Math.max(a.x, b.x) + Math.min(a.x + a.w, b.x + b.w)) / 2,
		);
		ys.add(
			a.y + a.h < b.y
				? (a.y + a.h + b.y) / 2
				: b.y + b.h < a.y
					? (b.y + b.h + a.y) / 2
					: (Math.max(a.y, b.y) + Math.min(a.y + a.h, b.y + b.h)) / 2,
		);
	}
	const gx = [...xs].sort((p, q) => p - q);
	const gy = [...ys].sort((p, q) => p - q);
	const ix = (v: number) => gx.indexOf(v);
	const iy = (v: number) => gy.indexOf(v);

	const blocked = (x0: number, y0: number, x1: number, y1: number): boolean => {
		const mx = (x0 + x1) / 2;
		const my = (y0 + y1) / 2;
		return obstacles.some((o) => strictlyInside(o, mx, my) || strictlyInside(o, x0, y0) || strictlyInside(o, x1, y1));
	};

	const W = gx.length;
	const startNode = iy(s2[1]) * W + ix(s2[0]);
	const goalNode = iy(e2[1]) * W + ix(e2[0]);
	const dirIndex = (d: Dir) => DIRS.findIndex((x) => same(x, d));

	// State = node * 5 + direction index (4 = no direction yet).
	const key = (node: number, d: number) => node * 5 + d;
	const dist = new Map<number, number>();
	const prev = new Map<number, number>();
	const open: { k: number; f: number }[] = [];
	const heuristic = (node: number) => Math.abs(gx[node % W]! - e2[0]) + Math.abs(gy[Math.floor(node / W)]! - e2[1]);
	const startDir = start.heading ? dirIndex(sHeading) : 4;
	const sk = key(startNode, startDir);
	dist.set(sk, 0);
	open.push({ k: sk, f: heuristic(startNode) });
	let goalKey = -1;

	while (open.length > 0) {
		let bi = 0;
		for (let i = 1; i < open.length; i++) if (open[i]!.f < open[bi]!.f) bi = i;
		const cur = open.splice(bi, 1)[0]!;
		const node = Math.floor(cur.k / 5);
		const d = cur.k % 5;
		const g = dist.get(cur.k)!;
		if (cur.f - heuristic(node) > g + 1e-9) continue;
		if (node === goalNode) {
			// A bound end must be entered travelling toward the shape, never away from it.
			if (!end.heading || d === 4 || !same(DIRS[d]!, eHeading)) {
				goalKey = cur.k;
				break;
			}
		}
		const x = node % W;
		const y = Math.floor(node / W);
		for (let nd = 0; nd < 4; nd++) {
			const dir = DIRS[nd]!;
			if (d !== 4 && opposite(DIRS[d]!, dir)) continue;
			const nx = x + dir[0];
			const ny = y + dir[1];
			if (nx < 0 || ny < 0 || nx >= W || ny >= gy.length) continue;
			if (blocked(gx[x]!, gy[y]!, gx[nx]!, gy[ny]!)) continue;
			const step = Math.abs(gx[nx]! - gx[x]!) + Math.abs(gy[ny]! - gy[y]!);
			const turn = d !== 4 && d !== nd ? bendCost : 0;
			const nk = key(ny * W + nx, nd);
			const ng = g + step + turn;
			if (ng < (dist.get(nk) ?? Infinity)) {
				dist.set(nk, ng);
				prev.set(nk, cur.k);
				open.push({ k: nk, f: ng + heuristic(ny * W + nx) });
			}
		}
	}

	let pts: Pt[];
	if (goalKey < 0) {
		pts = fallback(start.point, end.point, sHeading);
	} else {
		const chain: Pt[] = [];
		for (let k: number | undefined = goalKey; k !== undefined; k = prev.get(k)) {
			const node = Math.floor(k / 5);
			chain.push([gx[node % W]!, gy[Math.floor(node / W)]!]);
		}
		chain.reverse();
		pts = [start.point];
		// A free start is its own grid node, so the chain's first point repeats it.
		pts.push(...(start.heading ? chain : chain.slice(1)));
		pts.push(end.point);
	}
	return simplify(pts);
}

/** Two-bend route used when the grid search finds nothing (e.g. an end buried inside the other shape). */
function fallback(a: Pt, b: Pt, heading: Dir): Pt[] {
	if (heading[0] !== 0) {
		const mx = (a[0] + b[0]) / 2;
		return [a, [mx, a[1]], [mx, b[1]], b];
	}
	const my = (a[1] + b[1]) / 2;
	return [a, [a[0], my], [b[0], my], b];
}

/** Drop repeated points and points lying on a straight run. */
export function simplify(pts: readonly Pt[]): Pt[] {
	const out: Pt[] = [];
	for (const p of pts) {
		const last = out[out.length - 1];
		if (last && Math.abs(last[0] - p[0]) < 1e-6 && Math.abs(last[1] - p[1]) < 1e-6) continue;
		out.push(p);
	}
	for (let i = out.length - 2; i >= 1; i--) {
		const a = out[i - 1]!;
		const b = out[i]!;
		const c = out[i + 1]!;
		const collinear =
			(Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(b[0] - c[0]) < 1e-6) ||
			(Math.abs(a[1] - b[1]) < 1e-6 && Math.abs(b[1] - c[1]) < 1e-6);
		if (collinear) out.splice(i, 1);
	}
	return out;
}
