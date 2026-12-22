import type { Box, Point, Recognition } from "./types";

/**
 * Beautify: turns the recognizer's exact fit of a drawing into the shape the person meant.
 *
 * A hand-drawn circle is never quite round and a "level" rectangle is a few degrees off, so the raw fit keeps
 * both flaws. These thresholds decide when a flaw is small enough to be a slip of the pen rather than a choice.
 */

/** An ellipse, rectangle or diamond whose sides differ by at most this fraction of the longer one becomes a circle / square. */
export const REGULAR_TOLERANCE = 0.1;
/** A rectangle, ellipse, diamond or triangle base tilted by at most this many degrees becomes level. */
export const LEVEL_TOLERANCE_DEG = 10;
/** A line within this many degrees of horizontal, vertical or 45 degrees snaps to that angle. */
export const LINE_SNAP_TOLERANCE_DEG = 8;
/** Angles lines snap to without Shift. */
export const LINE_SNAP_STEP_DEG = 45;
/** Angle steps lines snap to when forced (Shift). */
export const LINE_FORCED_STEP_DEG = 15;

export interface BeautifyOptions {
	/**
	 * Force the clean result instead of waiting for the drawing to be close: circle / square whatever the aspect, and
	 * lines on the nearest {@link LINE_FORCED_STEP_DEG} step. Tilt of shapes still follows {@link LEVEL_TOLERANCE_DEG}.
	 */
	force?: boolean;
}

const DEG = Math.PI / 180;
const SQRT_HALF = Math.SQRT1_2;

/** Unit vector at `deg` degrees; exact for multiples of 45 so level and diagonal lines come out exact. */
function unit(deg: number): Point {
	const k = Math.round(deg / 45);
	if (Math.abs(deg - k * 45) < 1e-9) {
		const d = SQRT_HALF;
		const table: Point[] = [
			[1, 0],
			[d, d],
			[0, 1],
			[-d, d],
			[-1, 0],
			[-d, -d],
			[0, -1],
			[d, -d],
		];
		return table[((k % 8) + 8) % 8]!;
	}
	return [Math.cos(deg * DEG), Math.sin(deg * DEG)];
}

function regularBox(b: Box, force: boolean): Box {
	const longer = Math.max(b.w, b.h);
	if (longer <= 0 || (!force && Math.abs(b.w - b.h) / longer > REGULAR_TOLERANCE)) return b;
	const side = (b.w + b.h) / 2;
	const cx = b.x + b.w / 2;
	const cy = b.y + b.h / 2;
	return { x: cx - side / 2, y: cy - side / 2, w: side, h: side, angle: b.angle };
}

function levelAngle(angle: number, period: number): number {
	const nearest = Math.round(angle / period) * period;
	// `+ 0` keeps a snapped angle from being negative zero.
	return Math.abs(angle - nearest) <= LEVEL_TOLERANCE_DEG * DEG ? nearest + 0 : angle;
}

function rotateAbout(p: Point, c: Point, by: number): Point {
	const cos = Math.cos(by);
	const sin = Math.sin(by);
	const dx = p[0] - c[0];
	const dy = p[1] - c[1];
	return [c[0] + dx * cos - dy * sin, c[1] + dx * sin + dy * cos];
}

function boundsOf(points: readonly Point[]): Box {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const p of points) {
		minX = Math.min(minX, p[0]);
		maxX = Math.max(maxX, p[0]);
		minY = Math.min(minY, p[1]);
		maxY = Math.max(maxY, p[1]);
	}
	return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, angle: 0 };
}

/** A straight two-point line swung about its midpoint onto the nearest step, or untouched when too far off. */
function snapLine(points: readonly Point[], force: boolean): Point[] {
	const a = points[0]!;
	const b = points[1]!;
	const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
	if (len === 0) return [...points];
	const step = force ? LINE_FORCED_STEP_DEG : LINE_SNAP_STEP_DEG;
	const deg = Math.atan2(b[1] - a[1], b[0] - a[0]) / DEG;
	const nearest = Math.round(deg / step) * step;
	if (!force && Math.abs(deg - nearest) > LINE_SNAP_TOLERANCE_DEG) return [...points];
	const u = unit(nearest);
	const mx = (a[0] + b[0]) / 2;
	const my = (a[1] + b[1]) / 2;
	return [
		[mx - (u[0] * len) / 2, my - (u[1] * len) / 2],
		[mx + (u[0] * len) / 2, my + (u[1] * len) / 2],
	];
}

/**
 * The clean version of a recognition: near-circles and near-squares made regular around the same centre, small tilts
 * levelled, and straight lines snapped to horizontal, vertical and 45 degrees. Pure; returns a new recognition, and
 * leaves `'none'` and bent lines (more than two points) as they are.
 */
export function beautify(rec: Recognition, opts: BeautifyOptions = {}): Recognition {
	const force = opts.force === true;
	switch (rec.kind) {
		case "ellipse":
		case "rectangle":
		case "diamond": {
			const regular = regularBox(rec.box, force);
			// A circle has no orientation; anything else is levelled when close.
			const isRound = rec.kind === "ellipse" && regular.w === regular.h;
			const angle = isRound ? 0 : levelAngle(regular.angle, Math.PI);
			return { ...rec, box: { ...regular, angle } };
		}
		case "triangle": {
			// The base is level at angle 0 (apex up) and at a half turn (apex down).
			const angle = levelAngle(rec.box.angle, Math.PI);
			if (angle === rec.box.angle) return { ...rec };
			const centre: Point = [rec.box.x + rec.box.w / 2, rec.box.y + rec.box.h / 2];
			const box: Box = { ...rec.box, angle };
			if (!rec.points) return { ...rec, box };
			return { ...rec, box, points: rec.points.map((p) => rotateAbout(p, centre, angle - rec.box.angle)) };
		}
		case "line":
		case "arrow": {
			if (!rec.points || rec.points.length !== 2) return { ...rec };
			const points = snapLine(rec.points, force);
			return { ...rec, points, box: boundsOf(points) };
		}
		default:
			return { ...rec };
	}
}
