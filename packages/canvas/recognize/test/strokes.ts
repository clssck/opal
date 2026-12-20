/**
 * Small deterministic pen-stroke generators for tests that need one specific drawing (a 7 degree tilted rectangle, a
 * 43 degree line) rather than the random mix in `synth.ts`. Every one takes a seeded `Rng`, so a failure reproduces.
 * Coordinates are screen pixels at zoom 1.
 */
import type { Point } from "../src/types";
import type { Rng } from "./synth";

export const DEG = Math.PI / 180;

/** Pen jitter: white noise of about `sigma` px per sample. */
export function jitter(rng: Rng, pts: Point[], sigma = 0.8): Point[] {
	return pts.map((p): Point => [p[0] + rng.normal() * sigma, p[1] + rng.normal() * sigma]);
}

export interface EllipseSpec {
	cx: number;
	cy: number;
	a: number;
	b: number;
	tilt?: number;
	/** Lobes of radial wobble and its amplitude in px. */
	lobes?: number;
	amp?: number;
	phase?: number;
}

/** A hand-drawn ellipse: radial wobble plus per-sample jitter, 120 samples, slightly overshooting the start. */
export function ellipse(rng: Rng, s: EllipseSpec): Point[] {
	const { cx, cy, a, b, tilt = 0, lobes = 5, amp = 3, phase = 0 } = s;
	const n = 120;
	const pts: Point[] = [];
	for (let i = 0; i <= n + 4; i++) {
		const t = (i / n) * 2 * Math.PI;
		const wob = 1 + (amp * Math.sin(lobes * t + phase)) / Math.max(a, b);
		const x = a * wob * Math.cos(t);
		const y = b * wob * Math.sin(t);
		pts.push([cx + x * Math.cos(tilt) - y * Math.sin(tilt), cy + x * Math.sin(tilt) + y * Math.cos(tilt)]);
	}
	return jitter(rng, pts);
}

/**
 * The wobbly circle the owner's prod judge misread as a cloud: radius 90 with a 5-lobe +-6 wobble, squashed 8% in y.
 * Exact (no jitter), `samples` points around, centred on (`cx`, `cy`).
 */
export function wobblyCircle(cx: number, cy: number, samples: number, phase = 0): Point[] {
	const pts: Point[] = [];
	for (let i = 0; i <= samples; i++) {
		const t = (i / samples) * 2 * Math.PI;
		const r = 90 + 6 * Math.sin(5 * t + phase);
		pts.push([cx + r * Math.cos(t), cy + 0.92 * r * Math.sin(t)]);
	}
	return pts;
}

function rotated(pts: Point[], cx: number, cy: number, tilt: number): Point[] {
	return pts.map((p): Point => [
		cx + p[0] * Math.cos(tilt) - p[1] * Math.sin(tilt),
		cy + p[0] * Math.sin(tilt) + p[1] * Math.cos(tilt),
	]);
}

/** A rectangle outline drawn as one stroke with slightly bowed sides, rotated by `tilt` about its centre. */
export function rectangle(rng: Rng, cx: number, cy: number, w: number, h: number, tilt = 0): Point[] {
	const corners: Point[] = [
		[-w / 2, -h / 2],
		[w / 2, -h / 2],
		[w / 2, h / 2],
		[-w / 2, h / 2],
		[-w / 2, -h / 2],
	];
	const pts: Point[] = [];
	for (let e = 0; e < 4; e++) {
		const [p, q] = [corners[e]!, corners[e + 1]!];
		const steps = 30;
		const bow = rng.uniform(-2, 2);
		const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
		const nx = -(q[1] - p[1]) / len;
		const ny = (q[0] - p[0]) / len;
		for (let i = 0; i < steps; i++) {
			const f = i / steps;
			const off = bow * Math.sin(Math.PI * f);
			pts.push([p[0] + (q[0] - p[0]) * f + nx * off, p[1] + (q[1] - p[1]) * f + ny * off]);
		}
	}
	pts.push(corners[0]!);
	return jitter(rng, rotated(pts, cx, cy, tilt), 0.6);
}

export function diamond(rng: Rng, cx: number, cy: number, w: number, h: number, tilt = 0): Point[] {
	const v: Point[] = [
		[0, -h / 2],
		[w / 2, 0],
		[0, h / 2],
		[-w / 2, 0],
		[0, -h / 2],
	];
	const pts: Point[] = [];
	for (let e = 0; e < 4; e++) {
		for (let i = 0; i < 30; i++) {
			const f = i / 30;
			pts.push([v[e]![0] + (v[e + 1]![0] - v[e]![0]) * f, v[e]![1] + (v[e + 1]![1] - v[e]![1]) * f]);
		}
	}
	pts.push(v[0]!);
	return jitter(rng, rotated(pts, cx, cy, tilt), 0.6);
}

/** A straight stroke from `a` at `deg` degrees (screen angle, y down), `len` long, with jitter and slight irregular spacing. */
export function segment(rng: Rng, a: Point, deg: number, len: number): Point[] {
	const pts: Point[] = [];
	let s = 0;
	while (s < len) {
		pts.push([a[0] + s * Math.cos(deg * DEG), a[1] + s * Math.sin(deg * DEG)]);
		s += rng.uniform(2, 6);
	}
	pts.push([a[0] + len * Math.cos(deg * DEG), a[1] + len * Math.sin(deg * DEG)]);
	return jitter(rng, pts, 0.4);
}
