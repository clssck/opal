import {
	DEG,
	convexHull,
	dist,
	distToPolyline,
	distToSegment,
	fitLine,
	intersectLines,
	lineDist,
	minAreaRect,
	quarterTurnBox,
	smooth,
	trimmedMean,
	type Line,
} from "./geom";
import type { Ink } from "./ink";
import type { Box, Point } from "./types";

export type ClosedKind = "rectangle" | "ellipse" | "diamond" | "triangle";

/** How well an outline explains the ink. All distances in screen px. */
export interface ShapeMetrics {
	/** Trimmed mean distance from ink points to the outline. */
	err: number;
	/** RMS distance after dropping the worst 7% of ink points; sensitive to corners that an ellipse smooths over. */
	rms: number;
	/** Fraction of ink points farther than 10% of the shape size from the outline. */
	far: number;
	/** Fraction of the outline that has ink nearby (1 = fully drawn, lower = gaps). */
	cov: number;
	/** Characteristic size: a quarter of the outline perimeter (>= 20). */
	size: number;
}

export interface ClosedCandidate {
	kind: ClosedKind;
	/** Closed polygon tracing the fitted shape (ellipses are sampled). */
	outline: Point[];
	box: Box;
	/** Triangle vertices. */
	vertices?: Point[];
	metrics: ShapeMetrics;
	/** 0..1 multiplier encoding shape-specific plausibility (degenerate aspect, 45° rect/diamond ambiguity). */
	prior: number;
}

function nearInk(segs: Float64Array, px: number, py: number, tol: number): boolean {
	for (let i = 0; i < segs.length; i += 4) {
		if (distToSegment(px, py, segs[i]!, segs[i + 1]!, segs[i + 2]!, segs[i + 3]!) <= tol) return true;
	}
	return false;
}

/** Score a closed outline against the ink: fit error, stray ink, and how much of the outline is drawn. */
export function evaluateOutline(ink: Ink, outline: readonly Point[]): ShapeMetrics {
	const n = outline.length;
	let perim = 0;
	let area2 = 0;
	for (let i = 0; i < n; i++) {
		const a = outline[i]!;
		const b = outline[(i + 1) % n]!;
		perim += dist(a, b);
		area2 += a[0] * b[1] - b[0] * a[1];
	}
	const size = Math.max(perim / 4, 20);
	// 4A/P equals the side of a square but shrinks for thin strips, so ink inside
	// a thin shape (hatching between two long edges) is judged "far" even though
	// it is close in absolute terms.
	const thickness = (4 * Math.abs(area2)) / 2 / perim;

	const farTol = 0.1 * Math.min(size, Math.max(thickness, 8));
	const ds: number[] = [];
	let far = 0;
	for (const p of ink.cloud) {
		const d = distToPolyline(p, outline, true);
		ds.push(d);
		if (d > farTol) far++;
	}
	const err = trimmedMean(ds, 0.88);
	const keep = Math.ceil(ds.length * 0.93);
	let sq = 0;
	for (let i = 0; i < keep; i++) sq += ds[i]! * ds[i]!;
	const rms = Math.sqrt(sq / keep);

	const tol = Math.max(3.5, 0.07 * size);
	const step = Math.max(perim / 80, 2);
	let covered = 0;
	let total = 0;
	for (let i = 0; i < n; i++) {
		const a = outline[i]!;
		const b = outline[(i + 1) % n]!;
		const steps = Math.max(1, Math.round(dist(a, b) / step));
		for (let k = 0; k < steps; k++) {
			const t = (k + 0.5) / steps;
			total++;
			if (nearInk(ink.segs, a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), tol)) covered++;
		}
	}
	return { err, rms, far: far / ds.length, cov: covered / total, size };
}

// ---------------------------------------------------------------------------
// Ellipse
// ---------------------------------------------------------------------------

interface EllipseFit {
	cx: number;
	cy: number;
	a: number;
	b: number;
	theta: number;
	err: number;
}

/** Solve a 4x4 linear system by Gaussian elimination with partial pivoting. */
function solve4(m: number[][], rhs: number[]): number[] | null {
	const a = m.map((row, i) => [...row, rhs[i]!]);
	for (let c = 0; c < 4; c++) {
		let piv = c;
		for (let r = c + 1; r < 4; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[piv]![c]!)) piv = r;
		if (Math.abs(a[piv]![c]!) < 1e-12) return null;
		[a[c], a[piv]] = [a[piv]!, a[c]!];
		for (let r = c + 1; r < 4; r++) {
			const f = a[r]![c]! / a[c]![c]!;
			for (let k = c; k < 5; k++) a[r]![k]! -= f * a[c]![k]!;
		}
	}
	const x = [0, 0, 0, 0];
	for (let r = 3; r >= 0; r--) {
		let s = a[r]![4]!;
		for (let k = r + 1; k < 4; k++) s -= a[r]![k]! * x[k]!;
		x[r] = s / a[r]![r]!;
	}
	return x;
}

/**
 * Least-squares fit of an ellipse whose axes are rotated by `theta`:
 *   A x² + C y² + D x + E y = 1   (in the rotated, centroid-relative, normalised frame).
 * Fixing the orientation makes the problem linear; the caller searches theta.
 */
function ellipseAt(cloud: readonly Point[], mx: number, my: number, s0: number, theta: number): EllipseFit | null {
	const c = Math.cos(theta);
	const s = Math.sin(theta);
	const n = cloud.length;
	const xs = new Float64Array(n);
	const ys = new Float64Array(n);
	const nm = [
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
		[0, 0, 0, 0],
	];
	const rhs = [0, 0, 0, 0];
	for (let i = 0; i < n; i++) {
		const dx = (cloud[i]![0] - mx) / s0;
		const dy = (cloud[i]![1] - my) / s0;
		const x = dx * c + dy * s;
		const y = -dx * s + dy * c;
		xs[i] = x;
		ys[i] = y;
		const phi = [x * x, y * y, x, y];
		for (let j = 0; j < 4; j++) {
			rhs[j]! += phi[j]!;
			for (let k = j; k < 4; k++) nm[j]![k]! += phi[j]! * phi[k]!;
		}
	}
	for (let j = 0; j < 4; j++) for (let k = 0; k < j; k++) nm[j]![k] = nm[k]![j]!;
	const sol = solve4(nm, rhs);
	if (!sol) return null;
	const [A, C, D, E] = sol as [number, number, number, number];
	if (!(A > 0 && C > 0)) return null;
	const xc = -D / (2 * A);
	const yc = -E / (2 * C);
	const K = 1 + (D * D) / (4 * A) + (E * E) / (4 * C);
	if (!(K > 0)) return null;
	const a2 = K / A;
	const b2 = K / C;
	let sum = 0;
	for (let i = 0; i < n; i++) {
		const x = xs[i]! - xc;
		const y = ys[i]! - yc;
		const f = (x * x) / a2 + (y * y) / b2 - 1;
		const gx = (2 * x) / a2;
		const gy = (2 * y) / b2;
		sum += Math.abs(f) / (Math.sqrt(gx * gx + gy * gy) + 1e-12);
	}
	return {
		cx: mx + s0 * (xc * c - yc * s),
		cy: my + s0 * (xc * s + yc * c),
		a: s0 * Math.sqrt(a2),
		b: s0 * Math.sqrt(b2),
		theta,
		err: (sum / n) * s0,
	};
}

function fitEllipse(cloud: readonly Point[]): EllipseFit | null {
	const n = cloud.length;
	let mx = 0;
	let my = 0;
	for (const p of cloud) {
		mx += p[0];
		my += p[1];
	}
	mx /= n;
	my /= n;
	let sxx = 0;
	let sxy = 0;
	let syy = 0;
	for (const p of cloud) {
		const dx = p[0] - mx;
		const dy = p[1] - my;
		sxx += dx * dx;
		sxy += dx * dy;
		syy += dy * dy;
	}
	const s0 = Math.sqrt((sxx + syy) / n);
	if (!(s0 > 1e-6)) return null;
	// For a uniformly sampled outline the principal axes of the point cloud
	// coincide with the ellipse axes, so they seed the orientation search.
	const theta0 = 0.5 * Math.atan2(2 * sxy, sxx - syy);
	let best: EllipseFit | null = null;
	const consider = (theta: number) => {
		const f = ellipseAt(cloud, mx, my, s0, theta);
		if (f && (!best || f.err < best.err)) best = f;
	};
	for (const d of [0, -6, 6, -12, 12]) consider(theta0 + d * DEG);
	if (best) {
		const t = (best as EllipseFit).theta;
		consider(t - 3 * DEG);
		consider(t + 3 * DEG);
	}
	const fit = best as EllipseFit | null;
	if (!fit) return null;
	if (Math.min(fit.a, fit.b) < 4 || Math.min(fit.a, fit.b) < 0.12 * Math.max(fit.a, fit.b)) return null;
	return fit;
}

function ellipseOutline(f: EllipseFit): Point[] {
	const out: Point[] = [];
	const c = Math.cos(f.theta);
	const s = Math.sin(f.theta);
	const N = 40;
	for (let i = 0; i < N; i++) {
		const t = (i / N) * 2 * Math.PI;
		const x = f.a * Math.cos(t);
		const y = f.b * Math.sin(t);
		out.push([f.cx + x * c - y * s, f.cy + x * s + y * c]);
	}
	return out;
}

// ---------------------------------------------------------------------------
// Polygons
// ---------------------------------------------------------------------------

/** Visvalingam-style hull simplification: repeatedly drop the vertex that contributes least area. */
function reduceHull(hull: readonly Point[], max: number): Point[] {
	const pts = hull.slice();
	while (pts.length > max) {
		let best = 0;
		let bestArea = Infinity;
		for (let i = 0; i < pts.length; i++) {
			const p = pts[(i + pts.length - 1) % pts.length]!;
			const q = pts[i]!;
			const r = pts[(i + 1) % pts.length]!;
			const area = Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
			if (area < bestArea) {
				bestArea = area;
				best = i;
			}
		}
		pts.splice(best, 1);
	}
	return pts;
}

/** Maximum-area triangle (k=3) or quadrilateral (k=4) whose vertices are a subset of the convex polygon `p`. */
function maxAreaPolygon(p: readonly Point[], k: 3 | 4): Point[] | null {
	const n = p.length;
	if (n < k) return null;
	const cross = (a: Point, b: Point, c: Point, d: Point) =>
		(c[0] - a[0]) * (d[1] - b[1]) - (c[1] - a[1]) * (d[0] - b[0]);
	let best = -1;
	let result: Point[] | null = null;
	for (let i = 0; i < n; i++) {
		for (let j = i + 1; j < n; j++) {
			for (let l = j + 1; l < n; l++) {
				if (k === 3) {
					const a = Math.abs(
						(p[j]![0] - p[i]![0]) * (p[l]![1] - p[i]![1]) - (p[j]![1] - p[i]![1]) * (p[l]![0] - p[i]![0]),
					);
					if (a > best) {
						best = a;
						result = [p[i]!, p[j]!, p[l]!];
					}
					continue;
				}
				for (let m = l + 1; m < n; m++) {
					// Area of a convex quad = |(c - a) x (d - b)| / 2 for vertices a, b, c, d in order.
					const a = Math.abs(cross(p[i]!, p[j]!, p[l]!, p[m]!));
					if (a > best) {
						best = a;
						result = [p[i]!, p[j]!, p[l]!, p[m]!];
					}
				}
			}
		}
	}
	return result;
}

/**
 * Polish a rough polygon against the ink: assign every ink point to its
 * nearest edge, fit a line per edge from the interior of that edge (rounded
 * corners and overshoot tails excluded) and intersect neighbouring lines.
 * This removes overshoot/hook artefacts that a convex hull would keep.
 */
function refinePolygon(poly: Point[], cloud: readonly Point[], diag: number, iters: number): Point[] {
	let cur = poly;
	for (let it = 0; it < iters; it++) {
		const k = cur.length;
		let minEdge = Infinity;
		for (let i = 0; i < k; i++) minEdge = Math.min(minEdge, dist(cur[i]!, cur[(i + 1) % k]!));
		const assignTol = 0.35 * minEdge;
		const mid: number[][] = Array.from({ length: k }, () => []);
		const all: number[][] = Array.from({ length: k }, () => []);
		for (let idx = 0; idx < cloud.length; idx++) {
			const p = cloud[idx]!;
			let bestD = Infinity;
			let bestE = -1;
			let bestT = 0;
			for (let e = 0; e < k; e++) {
				const a = cur[e]!;
				const b = cur[(e + 1) % k]!;
				const d = distToSegment(p[0], p[1], a[0], a[1], b[0], b[1]);
				if (d < bestD) {
					bestD = d;
					bestE = e;
					const ex = b[0] - a[0];
					const ey = b[1] - a[1];
					bestT = ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / (ex * ex + ey * ey);
				}
			}
			if (bestE < 0 || bestD > assignTol) continue;
			all[bestE]!.push(idx);
			if (bestT >= 0.1 && bestT <= 0.9) mid[bestE]!.push(idx);
		}
		const lines: Line[] = [];
		for (let e = 0; e < k; e++) {
			const idx = mid[e]!.length >= 3 ? mid[e]! : all[e]!;
			if (idx.length < 3) return cur;
			let line = fitLine(cloud, idx);
			// One robust pass: drop points that sit far from the first fit.
			let ss = 0;
			for (const i of idx) ss += lineDist(line, cloud[i]!) ** 2;
			const cut = 2 * Math.sqrt(ss / idx.length) + 1;
			const kept = idx.filter((i) => lineDist(line, cloud[i]!) <= cut);
			if (kept.length >= 3) line = fitLine(cloud, kept);
			lines.push(line);
		}
		const next: Point[] = [];
		for (let i = 0; i < k; i++) {
			const v = intersectLines(lines[(i + k - 1) % k]!, lines[i]!);
			next.push(v && dist(v, cur[i]!) <= 0.35 * diag ? v : cur[i]!);
		}
		cur = next;
	}
	return cur;
}

function finite(box: Box): boolean {
	return Number.isFinite(box.x + box.y + box.w + box.h + box.angle);
}

/**
 * Squareness-gated penalty for the 45° ambiguity: a square rotated by ~45° is
 * the same outline as a diamond. Whichever reading needs the smaller tilt wins.
 */
function tiltPrior(angle: number, w: number, h: number): number {
	const sq = Math.min(w, h) / Math.max(w, h);
	return 1 - 0.9 * smooth(Math.abs(angle), 22 * DEG, 33 * DEG) * smooth(sq, 0.7, 0.85);
}

function rectangleFrom(ink: Ink, cx: number, cy: number, w: number, h: number, angle: number): ClosedCandidate | null {
	if (Math.min(w, h) < 8 || Math.min(w, h) < 0.1 * Math.max(w, h)) return null;
	const c = Math.cos(angle);
	const s = Math.sin(angle);
	const outline: Point[] = [
		[-w / 2, -h / 2],
		[w / 2, -h / 2],
		[w / 2, h / 2],
		[-w / 2, h / 2],
	].map(([x, y]) => [cx + x! * c - y! * s, cy + x! * s + y! * c] as Point);
	const box = quarterTurnBox(cx, cy, w, h, angle);
	if (!finite(box)) return null;
	return {
		kind: "rectangle",
		outline,
		box,
		metrics: evaluateOutline(ink, outline),
		prior: tiltPrior(box.angle, box.w, box.h),
	};
}

/** Rectangle whose orientation is the length-weighted circular mean of the quad's edge directions (mod 90°). */
function rectFromQuad(ink: Ink, q: readonly Point[]): ClosedCandidate | null {
	let sc = 0;
	let ss = 0;
	for (let i = 0; i < 4; i++) {
		const a = q[i]!;
		const b = q[(i + 1) % 4]!;
		const len = dist(a, b);
		const th = Math.atan2(b[1] - a[1], b[0] - a[0]);
		sc += len * Math.cos(4 * th);
		ss += len * Math.sin(4 * th);
	}
	const angle = Math.atan2(ss, sc) / 4;
	const ux = Math.cos(angle);
	const uy = Math.sin(angle);
	const us: number[] = [];
	const vs: number[] = [];
	for (let i = 0; i < 4; i++) {
		const a = q[i]!;
		const b = q[(i + 1) % 4]!;
		const mx = (a[0] + b[0]) / 2;
		const my = (a[1] + b[1]) / 2;
		const ex = b[0] - a[0];
		const ey = b[1] - a[1];
		// Edges roughly parallel to u fix a v offset; the others fix a u offset.
		if (Math.abs(ex * ux + ey * uy) > 0.7071 * Math.sqrt(ex * ex + ey * ey)) vs.push(-mx * uy + my * ux);
		else us.push(mx * ux + my * uy);
	}
	let u0: number;
	let u1: number;
	let v0: number;
	let v1: number;
	if (us.length === 2 && vs.length === 2) {
		u0 = Math.min(us[0]!, us[1]!);
		u1 = Math.max(us[0]!, us[1]!);
		v0 = Math.min(vs[0]!, vs[1]!);
		v1 = Math.max(vs[0]!, vs[1]!);
	} else {
		u0 = v0 = Infinity;
		u1 = v1 = -Infinity;
		for (const p of q) {
			const u = p[0] * ux + p[1] * uy;
			const v = -p[0] * uy + p[1] * ux;
			u0 = Math.min(u0, u);
			u1 = Math.max(u1, u);
			v0 = Math.min(v0, v);
			v1 = Math.max(v1, v);
		}
	}
	const mu = (u0 + u1) / 2;
	const mv = (v0 + v1) / 2;
	return rectangleFrom(ink, mu * ux - mv * uy, mu * uy + mv * ux, u1 - u0, v1 - v0, angle);
}

/**
 * Diamond (rhombus with vertices at the midpoints of its box sides) from a
 * quad: the axes are the mean direction of the two diagonals, kept
 * perpendicular.
 */
function diamondFromQuad(ink: Ink, q: readonly Point[]): ClosedCandidate | null {
	const d1 = Math.atan2(q[2]![1] - q[0]![1], q[2]![0] - q[0]![0]);
	const d2 = Math.atan2(q[3]![1] - q[1]![1], q[3]![0] - q[1]![0]) - Math.PI / 2;
	const angle = 0.5 * Math.atan2(Math.sin(2 * d1) + Math.sin(2 * d2), Math.cos(2 * d1) + Math.cos(2 * d2));
	const ux = Math.cos(angle);
	const uy = Math.sin(angle);
	const cx = (q[0]![0] + q[1]![0] + q[2]![0] + q[3]![0]) / 4;
	const cy = (q[0]![1] + q[1]![1] + q[2]![1] + q[3]![1]) / 4;
	const xs = q.map((p) => Math.abs((p[0] - cx) * ux + (p[1] - cy) * uy)).sort((a, b) => b - a);
	const ys = q.map((p) => Math.abs(-(p[0] - cx) * uy + (p[1] - cy) * ux)).sort((a, b) => b - a);
	const a = (xs[0]! + xs[1]!) / 2;
	const b = (ys[0]! + ys[1]!) / 2;
	const w = 2 * a;
	const h = 2 * b;
	if (Math.min(w, h) < 8 || Math.min(w, h) < 0.1 * Math.max(w, h)) return null;
	const outline: Point[] = [
		[cx + a * ux, cy + a * uy],
		[cx - b * uy, cy + b * ux],
		[cx - a * ux, cy - a * uy],
		[cx + b * uy, cy - b * ux],
	];
	const box = quarterTurnBox(cx, cy, w, h, angle);
	if (!finite(box)) return null;
	return {
		kind: "diamond",
		outline,
		box,
		metrics: evaluateOutline(ink, outline),
		prior: tiltPrior(box.angle, box.w, box.h),
	};
}

function triangleFrom(ink: Ink, t: readonly Point[]): ClosedCandidate | null {
	const longest = Math.max(dist(t[0]!, t[1]!), dist(t[1]!, t[2]!), dist(t[2]!, t[0]!));
	// Pick the base so the apex projects closest to the middle of it (most isosceles reading).
	let bestEdge = 0;
	let bestOff = Infinity;
	let minAlt = Infinity;
	for (let i = 0; i < 3; i++) {
		const a = t[i]!;
		const b = t[(i + 1) % 3]!;
		const apex = t[(i + 2) % 3]!;
		const len = dist(a, b);
		if (len === 0) return null;
		const ux = (b[0] - a[0]) / len;
		const uy = (b[1] - a[1]) / len;
		const along = (apex[0] - a[0]) * ux + (apex[1] - a[1]) * uy;
		const alt = Math.abs(-(apex[0] - a[0]) * uy + (apex[1] - a[1]) * ux);
		minAlt = Math.min(minAlt, alt);
		const off = Math.abs(along / len - 0.5);
		if (off < bestOff) {
			bestOff = off;
			bestEdge = i;
		}
	}
	if (minAlt < 0.15 * longest || minAlt < 6) return null;
	const a = t[bestEdge]!;
	const b = t[(bestEdge + 1) % 3]!;
	const apex = t[(bestEdge + 2) % 3]!;
	const len = dist(a, b);
	let ux = (b[0] - a[0]) / len;
	let uy = (b[1] - a[1]) / len;
	// Local y axis is v = (-uy, ux); make the apex sit on the negative-y ("up") side.
	if (-(apex[0] - a[0]) * uy + (apex[1] - a[1]) * ux > 0) {
		ux = -ux;
		uy = -uy;
	}
	let minU = Infinity;
	let maxU = -Infinity;
	let minV = Infinity;
	let maxV = -Infinity;
	for (const p of t) {
		const u = (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
		const v = -(p[0] - a[0]) * uy + (p[1] - a[1]) * ux;
		minU = Math.min(minU, u);
		maxU = Math.max(maxU, u);
		minV = Math.min(minV, v);
		maxV = Math.max(maxV, v);
	}
	const mu = (minU + maxU) / 2;
	const mv = (minV + maxV) / 2;
	const cx = a[0] + mu * ux - mv * uy;
	const cy = a[1] + mu * uy + mv * ux;
	const w = maxU - minU;
	const h = maxV - minV;
	const box: Box = { x: cx - w / 2, y: cy - h / 2, w, h, angle: Math.atan2(uy, ux) };
	if (!finite(box)) return null;
	const outline = t.slice();
	return {
		kind: "triangle",
		outline,
		box,
		vertices: outline,
		metrics: evaluateOutline(ink, outline),
		prior: 1,
	};
}

/** Fit every closed-shape hypothesis (ellipse, rectangle, diamond, triangle) to the ink. */
export function closedCandidates(ink: Ink): ClosedCandidate[] {
	const out: ClosedCandidate[] = [];
	// Below ~20 px a drawing is a click or a tick, not something worth turning into a shape.
	if (ink.diag < 20 || ink.cloud.length < 8) return out;

	const ell = fitEllipse(ink.cloud);
	if (ell) {
		const outline = ellipseOutline(ell);
		const box = quarterTurnBox(ell.cx, ell.cy, 2 * ell.a, 2 * ell.b, ell.theta);
		if (finite(box)) out.push({ kind: "ellipse", outline, box, metrics: evaluateOutline(ink, outline), prior: 1 });
	}

	const hull = convexHull(ink.cloud);
	if (hull.length < 3) return out;
	const reduced = reduceHull(hull, 12);

	const quad0 = maxAreaPolygon(reduced, 4);
	if (quad0) {
		const quad = refinePolygon(quad0, ink.cloud, ink.diag, 3);
		let rect = rectFromQuad(ink, quad);
		const mar = minAreaRect(hull);
		if (mar) {
			const alt = rectangleFrom(ink, mar.cx, mar.cy, mar.w, mar.h, mar.angle);
			if (alt && (!rect || alt.metrics.err < rect.metrics.err)) rect = alt;
		}
		if (rect) out.push(rect);
		const diamond = diamondFromQuad(ink, quad);
		if (diamond) out.push(diamond);
	}

	const tri0 = maxAreaPolygon(reduced, 3);
	if (tri0) {
		const tri = triangleFrom(ink, refinePolygon(tri0, ink.cloud, ink.diag, 3));
		if (tri) out.push(tri);
	}
	return out;
}
