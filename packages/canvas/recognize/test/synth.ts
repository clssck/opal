/**
 * Synthetic "hand-drawn" stroke generator used to measure and tune the
 * recognizer. It deliberately produces the imperfections a real pen/mouse
 * stroke has: low-frequency wobble plus per-sample jitter, irregular sample
 * spacing (speed changes), perturbed polygon vertices, rounded corners, bowed
 * edges, overshoot past the start point, open gaps (up to 15% of the
 * perimeter), rotation, a wide size range, and 1 to 4 strokes per closed shape.
 *
 * Everything is derived from a seeded RNG so failures reproduce exactly.
 * Coordinates are screen pixels at zoom 1.
 */
import type { Point } from "../src/types";

export type ShapeLabel = "rectangle" | "ellipse" | "diamond" | "triangle" | "line" | "arrow";
export type NegativeLabel = "scribble" | "zigzag" | "spiral" | "cross" | "hatch";
export type SampleLabel = ShapeLabel | NegativeLabel;

export const SHAPE_LABELS: ShapeLabel[] = ["rectangle", "ellipse", "diamond", "triangle", "line", "arrow"];
export const NEGATIVE_LABELS: NegativeLabel[] = ["scribble", "zigzag", "spiral", "cross", "hatch"];

export interface Sample {
	label: SampleLabel;
	strokes: Point[][];
	/** Ground truth beyond the label, when the label has one. */
	truth?: {
		/** Centre of closed shapes / midpoint of the endpoints of open ones. */
		center?: Point;
		/** Number of strokes the drawing was split into. */
		strokeCount: number;
		/** Arrow heads relative to the DRAWING order of the shaft. */
		arrowHead?: "end" | "start" | "both";
		/** Shaft endpoints in drawing order (line/arrow). */
		endpoints?: [Point, Point];
		/** True when a line/arrow shaft has an elbow. */
		bend?: boolean;
		/** Unrotated box size and rotation (radians) of a rectangle/diamond/ellipse. */
		box?: { w: number; h: number; angle: number };
		/** Ideal triangle vertices after rotation and placement. */
		vertices?: Point[];
	};
}

type Pt = [number, number];
const DEG = Math.PI / 180;

/** mulberry32: tiny, fast, good enough statistically for test data. */
export class Rng {
	/** Multiplier on every imperfection (wobble, vertex error, bow, rounding); 1 is the default "sloppy but legible". */
	noise = 1;
	private s: number;
	constructor(seed: number) {
		this.s = seed >>> 0;
	}
	next(): number {
		this.s = (this.s + 0x6d2b79f5) >>> 0;
		let t = this.s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}
	uniform(a: number, b: number): number {
		return a + (b - a) * this.next();
	}
	logUniform(a: number, b: number): number {
		return Math.exp(this.uniform(Math.log(a), Math.log(b)));
	}
	int(a: number, b: number): number {
		return Math.floor(this.uniform(a, b + 1));
	}
	chance(p: number): boolean {
		return this.next() < p;
	}
	sign(): 1 | -1 {
		return this.next() < 0.5 ? -1 : 1;
	}
	normal(): number {
		const u = Math.max(this.next(), 1e-12);
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.next());
	}
	weighted(weights: number[]): number {
		const total = weights.reduce((a, b) => a + b, 0);
		let r = this.next() * total;
		for (let i = 0; i < weights.length; i++) {
			r -= weights[i]!;
			if (r < 0) return i;
		}
		return weights.length - 1;
	}
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

interface Dense {
	pts: Pt[];
	cum: number[];
	total: number;
	closed: boolean;
}

function dense(pts: Pt[], closed: boolean): Dense {
	const cum = [0];
	const n = closed ? pts.length : pts.length - 1;
	for (let i = 0; i < n; i++) {
		const a = pts[i]!;
		const b = pts[(i + 1) % pts.length]!;
		cum.push(cum[i]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
	}
	return { pts, cum, total: cum[cum.length - 1]!, closed };
}

/** Point at arc length `s` (wraps for closed paths, clamps for open ones). */
function at(d: Dense, s: number): { p: Pt; tangent: Pt } {
	let t = s;
	if (d.closed) t = ((s % d.total) + d.total) % d.total;
	else t = Math.max(0, Math.min(d.total, s));
	let lo = 0;
	let hi = d.cum.length - 2;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (d.cum[mid]! <= t) lo = mid;
		else hi = mid - 1;
	}
	const a = d.pts[lo]!;
	const b = d.pts[(lo + 1) % d.pts.length]!;
	const seg = d.cum[lo + 1]! - d.cum[lo]! || 1;
	const f = (t - d.cum[lo]!) / seg;
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const l = Math.hypot(dx, dy) || 1;
	return { p: [a[0] + f * dx, a[1] + f * dy], tangent: [dx / l, dy / l] };
}

/** Sample a path every ~2 px (used to make dense ideal outlines). */
function densify(pts: Pt[], closed: boolean, step = 2): Pt[] {
	const d = dense(pts, closed);
	const n = Math.max(2, Math.ceil(d.total / step));
	const out: Pt[] = [];
	for (let i = 0; i < (closed ? n : n + 1); i++) out.push(at(d, (i / n) * d.total).p);
	return out;
}

function rotateAbout(pts: Pt[], center: Pt, angle: number): Pt[] {
	const c = Math.cos(angle);
	const s = Math.sin(angle);
	return pts.map(([x, y]) => [
		center[0] + (x - center[0]) * c - (y - center[1]) * s,
		center[1] + (x - center[0]) * s + (y - center[1]) * c,
	]);
}

/**
 * Turn an ideal dense path slice into pen input: irregular sample spacing
 * (pointer events arrive faster or slower with pen speed), low-frequency
 * wobble across the path, and white jitter.
 */
function handDraw(rng: Rng, ideal: Pt[], amp: number): Point[] {
	const d = dense(ideal, false);
	const l1 = rng.uniform(60, 200);
	const l2 = rng.uniform(25, 60);
	const a1 = amp * rng.uniform(0.4, 1);
	const a2 = amp * rng.uniform(0.1, 0.5);
	const p1 = rng.uniform(0, 2 * Math.PI);
	const p2 = rng.uniform(0, 2 * Math.PI);
	const out: Point[] = [];
	let s = 0;
	for (;;) {
		const { p, tangent } = at(d, s);
		const off = a1 * Math.sin((2 * Math.PI * s) / l1 + p1) + a2 * Math.sin((2 * Math.PI * s) / l2 + p2);
		out.push([p[0] - tangent[1] * off + rng.normal() * 0.5, p[1] + tangent[0] * off + rng.normal() * 0.5]);
		if (s >= d.total) break;
		s = Math.min(d.total, s + rng.uniform(2.5, 11));
	}
	return out;
}

// ---------------------------------------------------------------------------
// Closed shapes
// ---------------------------------------------------------------------------

interface ClosedShape {
	outline: Pt[];
	/** Arc-length positions of the corners (empty for smooth shapes). */
	corners: number[];
	perimeter: number;
	center: Pt;
	/** Polygon vertices before rotation (polygons only). */
	verts?: Pt[];
}

/** Closed polygon with bowed edges and rounded corners, as a dense outline. */
function polygonShape(rng: Rng, verts: Pt[], size: number): ClosedShape {
	const bow = rng.uniform(0, 0.02) * rng.noise;
	const pts: Pt[] = [];
	const cornerIdx: number[] = [];
	for (let i = 0; i < verts.length; i++) {
		const a = verts[i]!;
		const b = verts[(i + 1) % verts.length]!;
		const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
		const nx = -(b[1] - a[1]) / len;
		const ny = (b[0] - a[0]) / len;
		const sag = bow * len * rng.sign() * rng.uniform(0.3, 1);
		cornerIdx.push(pts.length);
		const n = Math.max(2, Math.ceil(len / 2));
		for (let k = 0; k < n; k++) {
			const t = k / n;
			const off = sag * Math.sin(Math.PI * t);
			pts.push([a[0] + t * (b[0] - a[0]) + nx * off, a[1] + t * (b[1] - a[1]) + ny * off]);
		}
	}
	// Moving-average smoothing rounds the corners.
	const half = Math.round((size * rng.uniform(0, 0.06) * rng.noise) / 2);
	let outline = pts;
	if (half >= 1) {
		const n = pts.length;
		outline = pts.map((_, i) => {
			let x = 0;
			let y = 0;
			for (let k = -half; k <= half; k++) {
				const p = pts[(i + k + n) % n]!;
				x += p[0];
				y += p[1];
			}
			return [x / (2 * half + 1), y / (2 * half + 1)] as Pt;
		});
	}
	const d = dense(outline, true);
	let cx = 0;
	let cy = 0;
	for (const v of verts) {
		cx += v[0];
		cy += v[1];
	}
	return {
		outline,
		corners: cornerIdx.map((i) => d.cum[i]!),
		perimeter: d.total,
		center: [cx / verts.length, cy / verts.length],
		verts,
	};
}

function ellipseShape(rng: Rng, a: number, b: number): ClosedShape {
	const A1 = rng.uniform(0, 0.03) * rng.noise;
	const A2 = rng.uniform(0, 0.02) * rng.noise;
	const p1 = rng.uniform(0, 2 * Math.PI);
	const p2 = rng.uniform(0, 2 * Math.PI);
	const N = Math.max(60, Math.ceil(Math.PI * (a + b)));
	const outline: Pt[] = [];
	for (let i = 0; i < N; i++) {
		const t = (i / N) * 2 * Math.PI;
		const r = 1 + A1 * Math.sin(2 * t + p1) + A2 * Math.sin(3 * t + p2);
		outline.push([a * r * Math.cos(t), b * r * Math.sin(t)]);
	}
	return { outline, corners: [], perimeter: dense(outline, true).total, center: [0, 0] };
}

/** Perturb vertices by up to `frac` of `size` per coordinate. */
function perturb(rng: Rng, verts: Pt[], size: number, frac: number): Pt[] {
	return verts.map(([x, y]) => [x + rng.uniform(-1, 1) * frac * size, y + rng.uniform(-1, 1) * frac * size]);
}

/**
 * Split a closed outline into 1..4 strokes. Either the loop is left open by
 * gaps totalling up to 15% of the perimeter, or it is closed with an
 * overshoot past the start (up to 8%). Cuts snap to corners most of the time,
 * as people lift the pen at corners.
 */
function drawClosed(rng: Rng, shape: ClosedShape, amp: number): { strokes: Point[][] } {
	const d = dense(shape.outline, true);
	const P = d.total;
	const n = [1, 2, 3, 4][rng.weighted([0.45, 0.2, 0.17, 0.18])]!;
	const useGap = rng.chance(0.7);
	const overshoot = useGap ? 0 : rng.uniform(0, 0.08) * P;
	const gapTotal = useGap ? rng.uniform(0, 0.15) * P : 0;
	const weights = Array.from({ length: n }, () => rng.uniform(0.1, 1));
	const wsum = weights.reduce((a, b) => a + b, 0);
	const gaps = weights.map((w) => (useGap ? (w / wsum) * gapTotal : rng.uniform(-0.01, 0.015) * P));
	const start =
		rng.chance(0.5) && shape.corners.length ? shape.corners[rng.int(0, shape.corners.length - 1)]! : rng.uniform(0, P);
	const dir = rng.sign();

	// Cut positions (arc length from the start), at least 10% of P apart.
	let cuts: number[] = [];
	for (let attempt = 0; attempt < 50; attempt++) {
		cuts = Array.from({ length: n - 1 }, () => rng.uniform(0.12, 0.88) * P).sort((a, b) => a - b);
		if (cuts.every((c, i) => i === 0 || c - cuts[i - 1]! >= 0.1 * P)) break;
	}
	if (shape.corners.length && rng.chance(0.6)) {
		cuts = cuts.map((c) => {
			let best = c;
			let bestD = Infinity;
			for (const k of shape.corners) {
				const rel = ((((k - start) * dir) % P) + P) % P;
				if (Math.abs(rel - c) < bestD) {
					bestD = Math.abs(rel - c);
					best = rel;
				}
			}
			return bestD < 0.12 * P ? best : c;
		});
		cuts.sort((a, b) => a - b);
	}

	const bounds = [0, ...cuts, P];
	const strokes: Point[][] = [];
	for (let i = 0; i < n; i++) {
		const s0 = bounds[i]! + (i === 0 ? 0 : gaps[i - 1]!);
		const s1 = bounds[i + 1]! - (i === n - 1 ? gaps[n - 1]! : 0) + (i === n - 1 ? overshoot : 0);
		if (s1 - s0 < 4) continue;
		const steps = Math.max(2, Math.ceil((s1 - s0) / 2));
		const ideal: Pt[] = [];
		for (let k = 0; k <= steps; k++) ideal.push(at(d, start + dir * (s0 + ((s1 - s0) * k) / steps)).p);
		strokes.push(handDraw(rng, ideal, amp));
	}
	return { strokes };
}

function place(rng: Rng, shape: ClosedShape, angle: number): { outline: Pt[]; verts?: Pt[]; center: Pt } {
	const c = shape.center;
	const at: Pt = [rng.uniform(250, 1750), rng.uniform(250, 1750)];
	const dx = at[0] - c[0];
	const dy = at[1] - c[1];
	const move = (pts: Pt[]) => rotateAbout(pts, c, angle).map(([x, y]) => [x + dx, y + dy] as Pt);
	return { outline: move(shape.outline), verts: shape.verts && move(shape.verts), center: at };
}

/**
 * Largest tilt a generated rectangle/diamond may have. A square rotated 45°
 * is the same outline as a diamond, so near-square shapes are kept within the
 * range where the reading is unambiguous; elongated ones may tilt further.
 */
function maxTilt(w: number, h: number): number {
	const sq = Math.min(w, h) / Math.max(w, h);
	if (sq >= 0.8) return 12 * DEG;
	if (sq >= 0.62) return 18 * DEG;
	return 35 * DEG;
}

function boxDims(rng: Rng): { w: number; h: number } {
	const w = rng.logUniform(45, 450);
	const aspect = rng.chance(0.35) ? rng.uniform(1, 1.25) : rng.logUniform(1, 3);
	const h = Math.max(30, w / aspect);
	return rng.chance(0.5) ? { w, h } : { w: h, h: w };
}

function finishClosed(
	rng: Rng,
	label: ShapeLabel,
	shape: ClosedShape,
	angle: number,
	dims?: { w: number; h: number },
): Sample {
	const placed = place(rng, shape, angle);
	const size = shape.perimeter / 4;
	const amp = Math.max(0.5, size * rng.uniform(0.005, 0.02) * rng.noise);
	const { strokes } = drawClosed(rng, { ...shape, outline: placed.outline, center: placed.center }, amp);
	return {
		label,
		strokes,
		truth: {
			center: placed.center,
			strokeCount: strokes.length,
			box: dims && { ...dims, angle },
			vertices: label === "triangle" ? placed.verts : undefined,
		},
	};
}

export function makeRectangle(rng: Rng): Sample {
	const { w, h } = boxDims(rng);
	const v: Pt[] = [
		[-w / 2, -h / 2],
		[w / 2, -h / 2],
		[w / 2, h / 2],
		[-w / 2, h / 2],
	];
	const shape = polygonShape(rng, perturb(rng, v, Math.min(w, h), 0.03 * rng.noise), Math.min(w, h));
	const tilt = maxTilt(w, h);
	return finishClosed(rng, "rectangle", shape, rng.uniform(-tilt, tilt), { w, h });
}

export function makeDiamond(rng: Rng): Sample {
	const { w, h } = boxDims(rng);
	const v: Pt[] = [
		[0, -h / 2],
		[w / 2, 0],
		[0, h / 2],
		[-w / 2, 0],
	];
	const shape = polygonShape(rng, perturb(rng, v, Math.min(w, h), 0.03 * rng.noise), Math.min(w, h));
	const tilt = maxTilt(w, h);
	return finishClosed(rng, "diamond", shape, rng.uniform(-tilt, tilt), { w, h });
}

export function makeEllipse(rng: Rng): Sample {
	const a = rng.logUniform(22, 225);
	const b = rng.chance(0.3) ? a * rng.uniform(0.9, 1) : Math.max(15, a * rng.logUniform(0.35, 1));
	return finishClosed(rng, "ellipse", ellipseShape(rng, a, b), rng.uniform(0, Math.PI), { w: 2 * a, h: 2 * b });
}

export function makeTriangle(rng: Rng): Sample {
	for (;;) {
		const base = rng.logUniform(50, 420);
		const height = Math.max(30, base * rng.uniform(0.4, 1.1));
		const v: Pt[] = perturb(
			rng,
			[
				[-base / 2, height / 3],
				[base / 2, height / 3],
				[rng.uniform(-0.3, 0.3) * base, (-2 * height) / 3],
			],
			Math.min(base, height),
			0.03 * rng.noise,
		);
		// Reject needle-like triangles: the smallest interior angle must be >= 25°.
		let minAngle = Infinity;
		for (let i = 0; i < 3; i++) {
			const a = v[i]!;
			const b = v[(i + 1) % 3]!;
			const c = v[(i + 2) % 3]!;
			const ang = Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.atan2(c[1] - a[1], c[0] - a[0]));
			minAngle = Math.min(minAngle, Math.min(ang, 2 * Math.PI - ang));
		}
		if (minAngle < 25 * DEG) continue;
		return finishClosed(rng, "triangle", polygonShape(rng, v, Math.min(base, height)), rng.uniform(-Math.PI, Math.PI));
	}
}

// ---------------------------------------------------------------------------
// Lines and arrows
// ---------------------------------------------------------------------------

interface Shaft {
	/** Ideal vertices from logical start to logical end. */
	verts: Pt[];
	bend: boolean;
	length: number;
}

function makeShaft(rng: Rng, elbowProb: number): Shaft {
	const L = rng.logUniform(45, 500);
	const angle = rng.uniform(-Math.PI, Math.PI);
	const cx = rng.uniform(250, 1750);
	const cy = rng.uniform(250, 1750);
	const ux = Math.cos(angle);
	const uy = Math.sin(angle);
	const a: Pt = [cx - (ux * L) / 2, cy - (uy * L) / 2];
	const b: Pt = [cx + (ux * L) / 2, cy + (uy * L) / 2];
	if (!rng.chance(elbowProb)) return { verts: [a, b], bend: false, length: L };
	// Elbow: the second leg turns by 40..105 degrees from the first.
	const l1 = rng.uniform(0.3, 0.7) * L;
	const l2 = L - l1;
	const turn = rng.sign() * rng.uniform(40, 105) * DEG;
	const e: Pt = [a[0] + ux * l1, a[1] + uy * l1];
	const b2: Pt = [e[0] + Math.cos(angle + turn) * l2, e[1] + Math.sin(angle + turn) * l2];
	return { verts: [a, e, b2], bend: true, length: l1 + l2 };
}

function bowed(rng: Rng, verts: Pt[]): Pt[] {
	if (verts.length !== 2) return densify(verts, false);
	const [a, b] = verts as [Pt, Pt];
	const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
	const sag = len * rng.uniform(0, 0.025) * rng.sign();
	const nx = -(b[1] - a[1]) / len;
	const ny = (b[0] - a[0]) / len;
	return densify(verts, false).map((p, i, arr) => {
		const t = i / (arr.length - 1);
		const off = sag * Math.sin(Math.PI * t);
		return [p[0] + nx * off, p[1] + ny * off] as Pt;
	});
}

/** The two barb end points of a head whose tip is `e` and which points along unit vector `u`. */
function barbs(rng: Rng, e: Pt, u: Pt, shaftLen: number): [Pt, Pt] {
	const size = Math.max(14, Math.min(70, shaftLen * rng.uniform(0.12, 0.28)));
	const make = (side: 1 | -1): Pt => {
		const ang = rng.uniform(18, 42) * DEG;
		const len = size * rng.uniform(0.85, 1.15);
		// Backward direction (-u) rotated by +/- ang around the tip; n = (-u_y, u_x) is the left normal.
		const dx = -u[0] * Math.cos(ang) + side * -u[1] * Math.sin(ang);
		const dy = -u[1] * Math.cos(ang) + side * u[0] * Math.sin(ang);
		return [e[0] + len * dx, e[1] + len * dy];
	};
	return [make(1), make(-1)];
}

function jitterPath(rng: Rng, pts: Pt[]): Point[] {
	return handDraw(rng, densify(pts, false), 0.4);
}

export function makeLine(rng: Rng): Sample {
	const shaft = makeShaft(rng, 0.28);
	const ideal = shaft.bend ? densify(shaft.verts, false) : bowed(rng, shaft.verts);
	const stroke = handDraw(rng, ideal, Math.max(0.5, shaft.length * rng.uniform(0.003, 0.015) * rng.noise));
	const flip = rng.chance(0.5);
	const drawn = flip ? stroke.slice().reverse() : stroke;
	const verts = flip ? shaft.verts.slice().reverse() : shaft.verts;
	return {
		label: "line",
		strokes: [drawn],
		truth: {
			strokeCount: 1,
			endpoints: [verts[0]!, verts[verts.length - 1]!],
			bend: shaft.bend,
			center: [(verts[0]![0] + verts[verts.length - 1]![0]) / 2, (verts[0]![1] + verts[verts.length - 1]![1]) / 2],
		},
	};
}

export function makeArrow(rng: Rng): Sample {
	const shaft = makeShaft(rng, 0.2);
	const v = shaft.verts;
	const n = v.length;
	const dirAt = (tip: Pt, prev: Pt): Pt => {
		const l = Math.hypot(tip[0] - prev[0], tip[1] - prev[1]);
		return [(tip[0] - prev[0]) / l, (tip[1] - prev[1]) / l];
	};
	const headsAt = [rng.weighted([0.2, 0.45, 0.35])]; // 0: logical start, 1: logical end, 2: both
	const heads: ("start" | "end")[] = headsAt[0] === 2 ? ["start", "end"] : headsAt[0] === 0 ? ["start"] : ["end"];
	// Drawing direction of the shaft: with a single head, a "continuation" head must sit at the drawn end.
	const continuation = heads.length === 1 && rng.chance(0.3);
	const flip = continuation ? heads[0] === "start" : rng.chance(0.5);

	const ideal = bowed(rng, v);
	const stroke = handDraw(
		rng,
		flip ? ideal.slice().reverse() : ideal,
		Math.max(0.5, shaft.length * rng.uniform(0.003, 0.015) * rng.noise),
	);
	const strokes: Point[][] = [stroke];

	for (const h of heads) {
		const tip: Pt = h === "end" ? v[n - 1]! : v[0]!;
		const prev: Pt = h === "end" ? v[n - 2]! : v[1]!;
		const u = dirAt(tip, prev);
		const apex: Pt = [tip[0] + rng.normal() * 1.2, tip[1] + rng.normal() * 1.2];
		const [b1, b2] = barbs(rng, apex, u, shaft.length);
		if (continuation) {
			// One continuous pen path: ...shaft -> tip -> barb -> tip -> barb.
			const tail = jitterPath(rng, [apex, b1, [apex[0] + rng.normal(), apex[1] + rng.normal()], b2]);
			strokes[0] = [...stroke, ...tail];
			continue;
		}
		const style = rng.int(0, 1);
		if (style === 0) strokes.push(jitterPath(rng, [b1, apex, b2]));
		else {
			strokes.push(
				jitterPath(rng, [apex, b1]),
				jitterPath(rng, [[apex[0] + rng.normal(), apex[1] + rng.normal()], b2]),
			);
		}
	}

	// Order strokes like a person might: shaft first usually, head strokes sometimes first.
	if (strokes.length > 1 && rng.chance(0.2)) strokes.reverse();

	const drawnVerts = flip ? v.slice().reverse() : v;
	const drawnHeads = heads.map((h) => (flip ? (h === "end" ? "start" : "end") : h));
	const arrowHead: "end" | "start" | "both" = drawnHeads.length === 2 ? "both" : drawnHeads[0]!;
	return {
		label: "arrow",
		strokes,
		truth: {
			strokeCount: strokes.length,
			arrowHead,
			endpoints: [drawnVerts[0]!, drawnVerts[drawnVerts.length - 1]!],
			bend: shaft.bend,
			center: [(v[0]![0] + v[n - 1]![0]) / 2, (v[0]![1] + v[n - 1]![1]) / 2],
		},
	};
}

// ---------------------------------------------------------------------------
// Things that are NOT primitives
// ---------------------------------------------------------------------------

export function makeScribble(rng: Rng): Sample {
	const size = rng.logUniform(60, 350);
	const cx = rng.uniform(300, 1700);
	const cy = rng.uniform(300, 1700);
	const pts: Pt[] = [];
	let x = rng.uniform(-0.5, 0.5) * size;
	let y = rng.uniform(-0.5, 0.5) * size;
	let heading = rng.uniform(0, 2 * Math.PI);
	const steps = rng.int(40, 140);
	const step = size / 10;
	for (let i = 0; i < steps; i++) {
		heading += rng.normal() * 0.9;
		x += Math.cos(heading) * step;
		y += Math.sin(heading) * step;
		// Reflect off the working box so the scribble stays compact.
		if (Math.abs(x) > size / 2) {
			x = Math.sign(x) * size - x;
			heading = Math.PI - heading;
		}
		if (Math.abs(y) > size / 2) {
			y = Math.sign(y) * size - y;
			heading = -heading;
		}
		pts.push([cx + x, cy + y]);
	}
	return { label: "scribble", strokes: [handDraw(rng, pts, 0.5)], truth: { strokeCount: 1 } };
}

export function makeZigzag(rng: Rng): Sample {
	const segments = rng.int(4, 12);
	const pitch = rng.uniform(15, 60);
	const width = rng.uniform(0.2, 0.9) * pitch * segments * 0.5 + 15;
	const angle = rng.uniform(-Math.PI, Math.PI);
	const cx = rng.uniform(300, 1700);
	const cy = rng.uniform(300, 1700);
	const pts: Pt[] = [];
	for (let i = 0; i <= segments; i++) {
		const along = (i - segments / 2) * pitch;
		const across = (i % 2 === 0 ? -1 : 1) * (width / 2) * rng.uniform(0.7, 1);
		pts.push([
			cx + along * Math.cos(angle) - across * Math.sin(angle),
			cy + along * Math.sin(angle) + across * Math.cos(angle),
		]);
	}
	return { label: "zigzag", strokes: [handDraw(rng, densify(pts, false), 0.5)], truth: { strokeCount: 1 } };
}

export function makeSpiral(rng: Rng): Sample {
	const R = rng.logUniform(25, 200);
	const turns = rng.uniform(1.5, 3.2);
	const r0 = rng.uniform(0, 0.35) * R;
	const phase = rng.uniform(0, 2 * Math.PI);
	const dir = rng.sign();
	const cx = rng.uniform(300, 1700);
	const cy = rng.uniform(300, 1700);
	const N = Math.ceil(turns * 2 * Math.PI * R);
	const pts: Pt[] = [];
	for (let i = 0; i <= N / 4; i++) {
		const f = i / (N / 4);
		const th = phase + dir * f * turns * 2 * Math.PI;
		const r = r0 + (R - r0) * f;
		pts.push([cx + r * Math.cos(th), cy + r * Math.sin(th)]);
	}
	const ordered = rng.chance(0.5) ? pts : pts.reverse();
	return { label: "spiral", strokes: [handDraw(rng, ordered, 0.5)], truth: { strokeCount: 1 } };
}

/** Two crossing strokes (an "x" or "+"): not a single primitive. */
export function makeCross(rng: Rng): Sample {
	const len = rng.logUniform(40, 250);
	const a = rng.uniform(-Math.PI, Math.PI);
	const cross = rng.uniform(55, 125) * DEG * rng.sign();
	const cx = rng.uniform(300, 1700);
	const cy = rng.uniform(300, 1700);
	const arm = (ang: number): Point[] =>
		handDraw(
			rng,
			densify(
				[
					[cx - (Math.cos(ang) * len) / 2, cy - (Math.sin(ang) * len) / 2],
					[cx + (Math.cos(ang) * len * rng.uniform(0.8, 1.2)) / 2, cy + (Math.sin(ang) * len) / 2],
				],
				false,
			),
			0.5,
		);
	return { label: "cross", strokes: [arm(a), arm(a + cross)], truth: { strokeCount: 2 } };
}

/** Several parallel strokes close together (shading/hatching). */
export function makeHatch(rng: Rng): Sample {
	const count = rng.int(3, 5);
	const len = rng.logUniform(40, 150);
	const gap = rng.uniform(8, 22);
	const angle = rng.uniform(-Math.PI, Math.PI);
	const cx = rng.uniform(300, 1700);
	const cy = rng.uniform(300, 1700);
	const strokes: Point[][] = [];
	for (let i = 0; i < count; i++) {
		const off = (i - (count - 1) / 2) * gap;
		const ox = cx - Math.sin(angle) * off;
		const oy = cy + Math.cos(angle) * off;
		strokes.push(
			handDraw(
				rng,
				densify(
					[
						[ox - (Math.cos(angle) * len) / 2, oy - (Math.sin(angle) * len) / 2],
						[ox + (Math.cos(angle) * len) / 2, oy + (Math.sin(angle) * len) / 2],
					],
					false,
				),
				0.5,
			),
		);
	}
	return { label: "hatch", strokes, truth: { strokeCount: count } };
}

export const MAKERS: Record<SampleLabel, (rng: Rng) => Sample> = {
	rectangle: makeRectangle,
	ellipse: makeEllipse,
	diamond: makeDiamond,
	triangle: makeTriangle,
	line: makeLine,
	arrow: makeArrow,
	scribble: makeScribble,
	zigzag: makeZigzag,
	spiral: makeSpiral,
	cross: makeCross,
	hatch: makeHatch,
};

export function generate(label: SampleLabel, count: number, seed: number, noise = 1): Sample[] {
	let hash = seed >>> 0;
	for (let i = 0; i < label.length; i++) hash = Math.imul(hash ^ label.charCodeAt(i), 16777619) >>> 0;
	const rng = new Rng(hash);
	rng.noise = noise;
	const out: Sample[] = [];
	for (let i = 0; i < count; i++) out.push(MAKERS[label](rng));
	return out;
}
