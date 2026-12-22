/**
 * Sketch-to-shape recognizer: freehand strokes in, clean diagram primitive out.
 *
 * Dependency-free, framework-agnostic, synchronous, and fast enough to run on
 * every pen-up (measured ~0.2 ms per drawing on Apple silicon). No models are
 * downloaded; this is the instant first tier, and `confidence` is meant to
 * gate whether a slower judge (e.g. a cloud vision model) is consulted.
 *
 * How it works (all thresholds in screen pixels, see `RecognizeOptions.scale`):
 *  1. Strokes are re-sampled at equal arc length (`ink.ts`).
 *  2. Closed hypotheses (`closed.ts`) are fitted to the pooled ink, so they do
 *     not care how many strokes it took or where the pen was lifted: an
 *     ellipse (least squares with an orientation search), and a triangle /
 *     rectangle / diamond from the convex hull's max-area polygon, polished by
 *     re-fitting one line per edge to the ink (which discards overshoot).
 *  3. Open hypotheses (`open.ts`): the longest stroke, minus any hook at its
 *     ends, is the shaft (straight, or with one elbow); remaining ink near a
 *     shaft end is tested for a two-barb arrowhead.
 *  4. Each hypothesis gets an absolute acceptability (fit error, stray ink,
 *     how much of the outline is drawn) and a sharper likelihood; confidence
 *     is acceptability times its likelihood share among the competitors
 *     (`recognize.ts`).
 *  5. `beautify` (`beautify.ts`, a separate pure step) turns the exact fit into the shape meant: near-circles and
 *     squares made regular, small tilts levelled, straight lines snapped to 0/45/90 degrees; `force` is Shift.
 *
 * Known limits, by design:
 *  - A square tilted ~45° is geometrically a diamond; whichever reading needs
 *    the smaller tilt wins and the other is reported as an alternative.
 *  - Drawings under ~20 px, or with more than 12 strokes, are `'none'`.
 *  - Only the primitives listed in `RecognizedKind` exist; arcs, curved
 *    connectors, stars etc. come back low-confidence or `'none'`.
 */
export { recognize } from "./recognize";
export {
	beautify,
	LEVEL_TOLERANCE_DEG,
	LINE_FORCED_STEP_DEG,
	LINE_SNAP_STEP_DEG,
	LINE_SNAP_TOLERANCE_DEG,
	REGULAR_TOLERANCE,
} from "./beautify";
export type { BeautifyOptions } from "./beautify";
export type { Alternative, Box, Point, RecognizeOptions, Recognition, RecognizedKind } from "./types";
