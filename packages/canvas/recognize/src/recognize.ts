import { closedCandidates, type ClosedCandidate } from "./closed";
import { falloff, smooth } from "./geom";
import { prepareInk, type Ink } from "./ink";
import { openCandidates, type OpenCandidate } from "./open";
import type { Alternative, Box, Point, RecognizeOptions, Recognition, RecognizedKind } from "./types";

/**
 * Scoring thresholds. Every `[lo, hi]` pair is a soft ramp: a feature at or
 * better than `lo` costs nothing, at or worse than `hi` it zeroes the
 * hypothesis, with a smooth interpolation in between. They were tuned against
 * the synthetic hand-drawn generator in `test/synth.ts` (dev seed, not the
 * seed the test suite asserts on).
 *
 * A hypothesis gets two numbers:
 *  - `abs`: is this an acceptable explanation of the ink at all (ramps below)?
 *  - `lik`: a sharper likelihood from the fit error, used only to split
 *    probability between competing hypotheses. Ramps are deliberately lenient
 *    (sloppy drawings must still pass); the likelihood is what separates a
 *    rounded diamond from an ellipse.
 */
const T = {
	/** Closed shapes: mean ink-to-outline distance as a fraction of the shape size. */
	closedErr: [0.03, 0.09],
	/** Closed shapes: fraction of ink far from the outline (scribble inside, spiral turns, tails). */
	closedFar: [0.04, 0.15],
	/** Closed shapes: fraction of the outline that has ink nearby (gaps lower it). */
	closedCov: [0.7, 0.84],
	/** Lines/arrows: shaft wobble as a fraction of shaft length. */
	openErr: [0.008, 0.03],
	/** Lines/arrows: fraction of ink not explained by shaft + barbs. */
	openUnexplained: [0.05, 0.25],
	/** Likelihood width (as a fraction of shape size) for closed-shape fit error. */
	closedSigma: 0.015,
	/** Likelihood width (as a fraction of shaft length) for line straightness. */
	openSigma: 0.02,
	/** A hypothesis needs at least this confidence to be reported instead of 'none'. */
	report: 0.3,
} as const;

interface Hypothesis {
	kind: Exclude<RecognizedKind, "none">;
	/** Absolute acceptability 0..1. */
	abs: number;
	/** Relative likelihood 0..1 used to share probability with competitors. */
	lik: number;
	/** Fills kind-specific fields (in screen px). */
	build: () => { box: Box; points?: Point[]; arrowHead?: "end" | "start" | "both" };
}

/** Pixel noise floor subtracted from fit errors: pointer coordinates are quantised to whole pixels. */
const NOISE_PX = 0.8;

/** More strokes than this is never one primitive (a shape takes at most ~4); also bounds the work per call. */
const MAX_STROKES = 12;

function gauss(x: number, sigma: number): number {
	return Math.exp(-((x / sigma) ** 2));
}

function closedHypothesis(c: ClosedCandidate): Hypothesis {
	const m = c.metrics;
	const err = Math.max(m.err - NOISE_PX, 0) / m.size;
	const rms = Math.max(m.rms - NOISE_PX, 0) / m.size;
	const abs =
		falloff(err, T.closedErr[0], T.closedErr[1]) *
		falloff(m.far, T.closedFar[0], T.closedFar[1]) *
		smooth(m.cov, T.closedCov[0], T.closedCov[1]) *
		c.prior;
	return { kind: c.kind, abs, lik: gauss(rms, T.closedSigma), build: () => ({ box: c.box, points: c.vertices }) };
}

function openHypothesis(o: OpenCandidate): Hypothesis {
	const abs =
		falloff(o.err, T.openErr[0], T.openErr[1]) *
		falloff(o.unexplained, T.openUnexplained[0], T.openUnexplained[1]) *
		o.headQuality;
	return {
		kind: o.kind,
		abs,
		lik: gauss(o.err, T.openSigma),
		build: () => {
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			for (const p of o.points) {
				minX = Math.min(minX, p[0]);
				maxX = Math.max(maxX, p[0]);
				minY = Math.min(minY, p[1]);
				maxY = Math.max(maxY, p[1]);
			}
			return {
				box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY, angle: 0 },
				points: o.points,
				arrowHead: o.arrowHead,
			};
		},
	};
}

function inkBox(ink: Ink): Box {
	return { x: ink.minX, y: ink.minY, w: ink.maxX - ink.minX, h: ink.maxY - ink.minY, angle: 0 };
}

function unscaleBox(b: Box, s: number): Box {
	return { x: b.x / s, y: b.y / s, w: b.w / s, h: b.h / s, angle: b.angle };
}

/**
 * Turn freehand strokes (one drawing gesture = one array of points; several
 * arrays = a multi-stroke drawing) into the primitive they most plausibly
 * depict, in well under a millisecond.
 *
 * `confidence` is a calibrated probability: a hypothesis's absolute fit
 * quality multiplied by its share of the likelihood among all competing
 * hypotheses, so ambiguous drawings (rounded rectangle vs ellipse, square vs
 * diamond) never reach the 0.75 auto-apply level. When nothing reaches
 * {@link T.report} the kind is `'none'` and the shapes that came closest are
 * listed as alternatives for a slower judge to examine.
 */
export function recognize(strokes: readonly (readonly Point[])[], opts: RecognizeOptions = {}): Recognition {
	const scale = opts.scale !== undefined && opts.scale > 0 && Number.isFinite(opts.scale) ? opts.scale : 1;
	const ink = prepareInk(strokes, scale);
	// Too small to be a deliberate shape, or too many strokes to be one primitive (handwriting, hatching).
	if (!ink || ink.diag < 8 || ink.strokes.length > MAX_STROKES) {
		return {
			kind: "none",
			confidence: 1,
			alternatives: [],
			box: ink ? unscaleBox(inkBox(ink), scale) : { x: 0, y: 0, w: 0, h: 0, angle: 0 },
		};
	}

	const hyps: Hypothesis[] = [];
	for (const c of closedCandidates(ink)) hyps.push(closedHypothesis(c));
	for (const o of openCandidates(ink)) hyps.push(openHypothesis(o));

	// Best hypothesis per kind, then split probability by relative likelihood.
	const best = new Map<Hypothesis["kind"], Hypothesis>();
	for (const h of hyps) {
		const cur = best.get(h.kind);
		if (!cur || h.abs * h.lik > cur.abs * cur.lik) best.set(h.kind, h);
	}
	let sum = 0;
	for (const h of best.values()) sum += h.abs * h.lik;
	const scored = [...best.values()]
		.map((h) => ({ h, conf: sum > 0 ? (h.abs * h.abs * h.lik) / sum : 0 }))
		.sort((a, b) => b.conf - a.conf);

	const top = scored[0];
	if (!top || top.conf < T.report) {
		const alternatives: Alternative[] = scored
			.filter((s) => s.conf >= 0.02)
			.map((s) => ({ kind: s.h.kind, confidence: s.conf }));
		return {
			kind: "none",
			confidence: 1 - (top?.conf ?? 0),
			alternatives,
			box: unscaleBox(inkBox(ink), scale),
		};
	}

	const built = top.h.build();
	const result: Recognition = {
		kind: top.h.kind,
		confidence: top.conf,
		alternatives: scored
			.slice(1)
			.filter((s) => s.conf >= 0.02)
			.map((s) => ({ kind: s.h.kind, confidence: s.conf })),
		box: unscaleBox(built.box, scale),
	};
	if (built.points) result.points = built.points.map((p): Point => [p[0] / scale, p[1] / scale]);
	if (built.arrowHead) result.arrowHead = built.arrowHead;
	return result;
}
