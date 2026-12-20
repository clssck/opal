import {
	DEG,
	dist,
	distToPolyline,
	distToSegment,
	fitLine,
	intersectLines,
	lineDist,
	projectOnLine,
	smooth,
	trimmedMean,
	type Line,
} from "./geom";
import type { Ink } from "./ink";
import type { Point } from "./types";

export interface OpenCandidate {
	kind: "line" | "arrow";
	/** Cleaned shaft vertices in drawing order (2, or 3 with an elbow). */
	points: Point[];
	arrowHead?: "end" | "start" | "both";
	/** Shaft straightness error relative to the shaft length (px noise floor removed). */
	err: number;
	/** Fraction of the ink not explained by the shaft (+ detected barbs). */
	unexplained: number;
	/** 0..1 confidence that the detected head(s) are real arrowheads (1 for a plain line). */
	headQuality: number;
	/** Chord length of the shaft in px. */
	size: number;
}

interface Shaft {
	pts: Point[];
	/** Trimmed mean distance of the shaft ink to the fitted polyline, px. */
	err: number;
	/** Fitted line of each leg (1 or 2). */
	legs: Line[];
	length: number;
}

interface HeadFit {
	apex: Point;
	tips: [Point, Point];
	/** Fraction of head ink explained by the two barbs, mapped to 0..1. */
	quality: number;
}

function unit(ax: number, ay: number): [number, number] {
	const l = Math.sqrt(ax * ax + ay * ay) || 1;
	return [ax / l, ay / l];
}

/**
 * Fit the shaft: a straight line, or a two-leg polyline when the stroke
 * clearly bends (the bend must be both large and fit much better than a line).
 */
function fitShaft(ps: readonly Point[]): Shaft | null {
	const a = ps[0]!;
	const b = ps[ps.length - 1]!;
	const length = dist(a, b);
	if (length < 16) return null;

	const line = fitLine(ps);
	const lineErr = trimmedMean(
		ps.map((p) => lineDist(line, p)),
		0.9,
	);
	const straight: Shaft = { pts: [projectOnLine(line, a), projectOnLine(line, b)], err: lineErr, legs: [line], length };

	// Candidate elbow: the stroke point farthest from the chord.
	const [cx, cy] = unit(b[0] - a[0], b[1] - a[1]);
	let ic = 0;
	let dmax = 0;
	for (let i = 0; i < ps.length; i++) {
		const d = Math.abs((ps[i]![0] - a[0]) * cy - (ps[i]![1] - a[1]) * cx);
		if (d > dmax) {
			dmax = d;
			ic = i;
		}
	}
	if (dmax < Math.max(6, 0.07 * length) || ic < 2 || ic > ps.length - 3) return straight;
	const corner = ps[ic]!;
	const len1 = dist(a, corner);
	const len2 = dist(corner, b);
	if (Math.min(len1, len2) < 0.15 * length) return straight;

	const away = (from: number, to: number, leg: number) => {
		const idx: number[] = [];
		for (let i = from; i <= to; i++) if (dist(ps[i]!, corner) > 0.15 * leg) idx.push(i);
		return idx.length >= 3 ? idx : undefined;
	};
	const i1 = away(0, ic, len1);
	const i2 = away(ic, ps.length - 1, len2);
	if (!i1 || !i2) return straight;
	const l1 = fitLine(ps, i1);
	const l2 = fitLine(ps, i2);
	const elbow = intersectLines(l1, l2);
	if (!elbow || dist(elbow, corner) > 0.3 * length) return straight;
	const pa = projectOnLine(l1, a);
	const pb = projectOnLine(l2, b);
	const poly: Point[] = [pa, elbow, pb];
	// Interior angle at the elbow: very sharp "V" strokes are more likely a head than a connector.
	const [v1x, v1y] = unit(pa[0] - elbow[0], pa[1] - elbow[1]);
	const [v2x, v2y] = unit(pb[0] - elbow[0], pb[1] - elbow[1]);
	if (Math.acos(Math.max(-1, Math.min(1, v1x * v2x + v1y * v2y))) < 50 * DEG) return straight;
	const bendErr = trimmedMean(
		ps.map((p) => distToPolyline(p, poly, false)),
		0.9,
	);
	if (bendErr > 0.5 * lineErr) return straight;
	return { pts: poly, err: bendErr, legs: [l1, l2], length };
}

/**
 * Look for an arrowhead at shaft end `e` (outward direction u) in the ink
 * pieces assigned to that end: two barbs fanning backwards from a common
 * apex, one on each side of the shaft.
 */
function detectHead(e: Point, ux: number, uy: number, shaftLen: number, ink: readonly Point[]): HeadFit | null {
	if (ink.length < 4) return null;
	let fmax = -Infinity;
	for (const q of ink) fmax = Math.max(fmax, (q[0] - e[0]) * ux + (q[1] - e[1]) * uy);
	// The apex is the forward-most ink; average the cluster for stability.
	const band = Math.max(2, 0.02 * shaftLen);
	let tx = 0;
	let ty = 0;
	let tc = 0;
	for (const q of ink) {
		if ((q[0] - e[0]) * ux + (q[1] - e[1]) * uy >= fmax - band) {
			tx += q[0];
			ty += q[1];
			tc++;
		}
	}
	const apex: Point = [tx / tc, ty / tc];
	if (dist(apex, e) > 0.2 * shaftLen + 6) return null;

	const bx = -ux;
	const by = -uy;
	const nx = -uy;
	const ny = ux;
	const sides: { rho: number; ang: number }[][] = [[], []];
	for (const q of ink) {
		const rx = q[0] - apex[0];
		const ry = q[1] - apex[1];
		const rho = Math.sqrt(rx * rx + ry * ry);
		if (rho < 3) continue;
		const along = rx * bx + ry * by;
		const side = rx * nx + ry * ny;
		const ang = Math.atan2(Math.abs(side), along);
		if (ang < 5 * DEG || ang > 90 * DEG) continue;
		sides[side >= 0 ? 0 : 1]!.push({ rho, ang });
	}
	const tips: Point[] = [];
	const lens: number[] = [];
	const angs: number[] = [];
	for (let s = 0; s < 2; s++) {
		const pts = sides[s]!;
		if (pts.length < 3) return null;
		let len = 0;
		let minRho = Infinity;
		for (const p of pts) {
			len = Math.max(len, p.rho);
			minRho = Math.min(minRho, p.rho);
		}
		if (len < Math.max(7, 0.05 * shaftLen) || len > 0.7 * shaftLen) return null;
		if (minRho > Math.max(6, 0.3 * len)) return null;
		const far = pts.filter((p) => p.rho >= 0.5 * len);
		let mean = 0;
		for (const p of far) mean += p.ang;
		mean /= far.length;
		let varSum = 0;
		for (const p of far) varSum += (p.ang - mean) ** 2;
		if (mean < 8 * DEG || mean > 75 * DEG || Math.sqrt(varSum / far.length) > 12 * DEG) return null;
		const sign = s === 0 ? 1 : -1;
		tips.push([
			apex[0] + len * (bx * Math.cos(mean) + sign * nx * Math.sin(mean)),
			apex[1] + len * (by * Math.cos(mean) + sign * ny * Math.sin(mean)),
		]);
		lens.push(len);
		angs.push(mean);
	}
	const ratio = Math.min(lens[0]!, lens[1]!) / Math.max(lens[0]!, lens[1]!);
	if (ratio < 0.45 || Math.abs(angs[0]! - angs[1]!) > 40 * DEG) return null;

	const tol = Math.max(2.5, 0.2 * ((lens[0]! + lens[1]!) / 2));
	let ok = 0;
	let total = 0;
	for (const q of ink) {
		if (dist(q, apex) < 3) continue;
		total++;
		const d = Math.min(
			distToSegment(q[0], q[1], apex[0], apex[1], tips[0]![0], tips[0]![1]),
			distToSegment(q[0], q[1], apex[0], apex[1], tips[1]![0], tips[1]![1]),
		);
		if (d <= tol) ok++;
	}
	return { apex, tips: [tips[0]!, tips[1]!], quality: smooth(total ? ok / total : 0, 0.6, 0.9) };
}

/**
 * Index where the stroke first (`fromEnd` false) or last (`fromEnd` true)
 * gets within a few px of its greatest distance from `from`. Taking the first
 * or last visit rather than the absolute maximum keeps tip -> barb -> tip
 * excursions out of the shaft: the pen returns to the tip at almost exactly
 * the same distance, so the maximum alone could land on either visit.
 */
function reach(pts: readonly Point[], from: Point, fromEnd: boolean): number {
	let maxD = 0;
	for (const p of pts) maxD = Math.max(maxD, dist(p, from));
	const threshold = maxD - Math.max(4, 0.04 * maxD);
	if (fromEnd) {
		for (let i = pts.length - 1; i > 0; i--) if (dist(pts[i]!, from) >= threshold) return i;
		return 0;
	}
	for (let i = 0; i < pts.length; i++) if (dist(pts[i]!, from) >= threshold) return i;
	return pts.length - 1;
}

function pieceLength(p: readonly Point[]): number {
	let len = 0;
	for (let i = 1; i < p.length; i++) len += dist(p[i - 1]!, p[i]!);
	return len;
}

/**
 * True when `piece` (ink hanging off the shaft end `tip`) folds back over the
 * shaft, as arrowhead barbs do: its reach along `inward` (the direction from
 * the tip into the shaft) is a large share of its total reach. An elbow's
 * first leg runs sideways instead, so it is left in the shaft.
 */
function foldsBack(piece: readonly Point[], tip: Point, inward: readonly [number, number]): boolean {
	let maxIn = 0;
	let maxDist = 0;
	for (const q of piece) {
		const dx = q[0] - tip[0];
		const dy = q[1] - tip[1];
		maxIn = Math.max(maxIn, dx * inward[0] + dy * inward[1]);
		maxDist = Math.max(maxDist, Math.sqrt(dx * dx + dy * dy));
	}
	return maxDist > 0 && maxIn >= 0.35 * maxDist;
}

/**
 * Line / arrow hypotheses. The shaft is the longest stroke with any hook cut
 * off at its two extremities; everything else (extra strokes and the cut-off
 * tails) is arrowhead evidence for whichever shaft end it sits next to.
 */
export function openCandidates(ink: Ink): OpenCandidate[] {
	let main = 0;
	for (let i = 1; i < ink.lengths.length; i++) if (ink.lengths[i]! > ink.lengths[main]!) main = i;
	const path = ink.strokes[main]!;
	if (ink.lengths[main]! < 0.4 * ink.length || path.length < 3) return [];
	// A single stroke that returns to its start is a closed shape, not a connector.
	const first = path[0]!;
	const last = path[path.length - 1]!;
	if (dist(first, last) < 0.2 * ink.lengths[main]! && ink.diag < 0.45 * ink.lengths[main]!) return [];

	// Cut the shaft at its extreme points so a head drawn as a continuation of
	// the stroke (tip -> barb -> tip -> barb) becomes separate head ink.
	const iEnd = reach(path, first, false);
	const iStart = reach(path, last, true);
	let shaftPts: Point[] = path;
	const pieces: { pts: Point[]; end: 0 | 1 | -1 }[] = [];
	if (iStart < iEnd) {
		// Only ink that folds back over the shaft counts as a hook; short tails are pen jitter.
		const minTail = Math.max(6, 0.04 * dist(path[iStart]!, path[iEnd]!));
		const lead = path.slice(0, iStart + 1);
		const tail = path.slice(iEnd);
		const along = unit(path[iEnd]![0] - path[iStart]![0], path[iEnd]![1] - path[iStart]![1]);
		const cutStart = pieceLength(lead) >= minTail && foldsBack(lead, path[iStart]!, along) ? iStart : 0;
		const cutEnd =
			pieceLength(tail) >= minTail && foldsBack(tail, path[iEnd]!, [-along[0], -along[1]]) ? iEnd : path.length - 1;
		shaftPts = path.slice(cutStart, cutEnd + 1);
		if (cutStart > 0) pieces.push({ pts: lead, end: 0 });
		if (cutEnd < path.length - 1) pieces.push({ pts: tail, end: 1 });
	}
	const shaft = fitShaft(shaftPts);
	if (!shaft) return [];
	const L = shaft.length;
	const s = shaft.pts;
	const ends: [Point, Point] = [s[0]!, s[s.length - 1]!];
	for (let i = 0; i < ink.strokes.length; i++) {
		if (i !== main && ink.lengths[i]! >= 5) pieces.push({ pts: ink.strokes[i]!, end: -1 });
	}
	const headInk: Point[][] = [[], []];
	for (const piece of pieces) {
		if (pieceLength(piece.pts) < 5) continue;
		let end = piece.end;
		if (end < 0) {
			let d0 = Infinity;
			let d1 = Infinity;
			for (const q of piece.pts) {
				d0 = Math.min(d0, dist(q, ends[0]));
				d1 = Math.min(d1, dist(q, ends[1]));
			}
			if (Math.min(d0, d1) > 0.3 * L + 8) continue;
			end = d1 < d0 ? 1 : 0;
		}
		for (const q of piece.pts) headInk[end]!.push(q);
	}

	const outward: [[number, number], [number, number]] = [
		unit(s[0]![0] - s[1]![0], s[0]![1] - s[1]![1]),
		unit(s[s.length - 1]![0] - s[s.length - 2]![0], s[s.length - 1]![1] - s[s.length - 2]![1]),
	];
	const heads: (HeadFit | null)[] = [0, 1].map((k) =>
		detectHead(ends[k]!, outward[k]![0], outward[k]![1], L, headInk[k]!),
	);

	// Ink explained by the shaft is simply the shaft's own sub-stroke (its
	// straightness is scored separately via `err`); head ink counts as explained
	// only where it lies on a detected barb.
	const total = ink.cloud.length;
	const unexplained = (explainedHead: number): number => Math.max(0, total - shaftPts.length - explainedHead) / total;
	const rel = Math.max(shaft.err - 0.8, 0) / L;

	// A confidently detected head is positive evidence against "plain line".
	const headEvidence = Math.max(heads[0]?.quality ?? 0, heads[1]?.quality ?? 0);
	const out: OpenCandidate[] = [
		{ kind: "line", points: s.slice(), err: rel, unexplained: unexplained(0), headQuality: 1 - headEvidence, size: L },
	];

	if (heads[0] || heads[1]) {
		const pts = s.slice();
		let quality = 1;
		let explainedHead = 0;
		for (let k = 0; k < 2; k++) {
			const h = heads[k];
			if (!h) continue;
			quality = Math.min(quality, h.quality);
			const tol = Math.max(3, (0.2 * (dist(h.apex, h.tips[0]) + dist(h.apex, h.tips[1]))) / 2);
			for (const q of headInk[k]!) {
				const d = Math.min(
					distToSegment(q[0], q[1], h.apex[0], h.apex[1], h.tips[0][0], h.tips[0][1]),
					distToSegment(q[0], q[1], h.apex[0], h.apex[1], h.tips[1][0], h.tips[1][1]),
				);
				if (d <= tol) explainedHead++;
			}
			// The arrow ends exactly at the apex, snapped onto the shaft's last leg.
			const leg = shaft.legs[k === 0 ? 0 : shaft.legs.length - 1]!;
			pts[k === 0 ? 0 : pts.length - 1] = projectOnLine(leg, h.apex);
		}
		out.push({
			kind: "arrow",
			points: pts,
			arrowHead: heads[0] && heads[1] ? "both" : heads[1] ? "end" : "start",
			err: rel,
			unexplained: unexplained(explainedHead),
			headQuality: quality,
			size: L,
		});
	}
	return out;
}
