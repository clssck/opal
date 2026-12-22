/** A pointer sample in the caller's coordinate space (usually canvas/world units). */
export type Point = readonly [x: number, y: number];

export type RecognizedKind = "rectangle" | "ellipse" | "diamond" | "triangle" | "line" | "arrow" | "none";

/**
 * A (possibly rotated) box.
 *
 * `x`/`y`/`w`/`h` describe the UNROTATED box; the shape is then rotated by
 * `angle` radians (clockwise on a y-down screen) about the box centre
 * `(x + w/2, y + h/2)`.
 *
 * - rectangle / ellipse / diamond: `angle` is normalised to (-π/4, π/4]
 *   (w and h are swapped to make that possible), so a 90° rotated shape
 *   reports angle 0 with w and h exchanged.
 * - triangle: the box is aligned with the triangle's base, so that the
 *   apex lies on the "up" (negative local y) side. `angle` is in (-π, π].
 *   The exact vertices are in `Recognition.points`.
 * - line / arrow / none: the axis-aligned bounds of the points / ink, angle 0.
 */
export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
	angle: number;
}

export interface Alternative {
	kind: RecognizedKind;
	confidence: number;
}

export interface Recognition {
	kind: RecognizedKind;
	/**
	 * 0..1. For a shape kind: calibrated probability that `kind` is right, so
	 * >= 0.75 is safe to auto-apply. For `'none'`: confidence that the ink is
	 * NOT any primitive (1 - confidence of the best shape alternative).
	 */
	confidence: number;
	/** Other hypotheses, sorted by descending confidence, never containing `kind`. */
	alternatives: Alternative[];
	box: Box;
	/**
	 * line/arrow: cleaned vertices in drawing order of the shaft stroke
	 * (2 points, or 3 when the stroke clearly bends: start, elbow, end).
	 * triangle: the 3 fitted vertices.
	 */
	points?: Point[];
	/** Which end(s) of `points` carry an arrow head ('end' = last point). */
	arrowHead?: "end" | "start" | "both";
}

export interface RecognizeOptions {
	/**
	 * Viewport zoom (screen px per input unit). Every pixel threshold inside the
	 * recognizer is expressed in screen pixels, so pass the current zoom when
	 * the strokes are in world units. Defaults to 1.
	 */
	scale?: number;
}
