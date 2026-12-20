import {
	absolutePoints,
	elementBounds,
	type Box,
	type Element,
	type FreedrawElement,
	type Id,
	type Style,
} from "@opal/canvas-model";
import { beautify } from "@opal/canvas-recognize/beautify";
import type { Point, Recognition } from "@opal/canvas-recognize";
import type { recognize } from "@opal/canvas-recognize/recognize";
import type { Pt } from "@opal/canvas-render";
import { inFrame } from "./actions";
import { findBindTarget, makeBinding, routeConnector } from "./binding";
import type { EditorEvents } from "./editor";
import { createConnector, createShape } from "./ops";
import type { Guide } from "./snap";
import type { Defaults, Store } from "./store";

type Recognize = typeof recognize;

let recognizer: Recognize | null = null;
let loading: Promise<Recognize> | null = null;

/** The recogniser is most of the code Smart sketch needs and only a drawn stroke wants it, so it is fetched on the first stroke (or `Sketch.warm`) instead of with the page. */
function loadRecognizer(): Promise<Recognize> {
	// Nothing on the first-load path imports `@opal/canvas-recognize/recognize`, so the bundler gives it a chunk of its own.
	loading ??= import("@opal/canvas-recognize/recognize").then(
		(m) => (recognizer = m.recognize),
		(err) => {
			loading = null;
			throw err;
		},
	);
	return loading;
}

/** A recognition the editor did not apply on its own, for the UI to confirm or send for an AI check. */
export interface SketchCandidate {
	/** The freedraw elements the candidate was computed from (still in the scene). */
	elementIds: Id[];
	recognition: Recognition;
	/** Shift was held while the sketch was finished: force a circle / square and 15 degree line steps. */
	force?: boolean;
	/** Set to false when Ctrl/Cmd was held: place the clean shape exactly, without grid or alignment snapping. */
	snap?: boolean;
}

/** The parts of the editor Smart sketch uses. `Editor` is one; tests supply another over a plain store. */
export interface SketchHost {
	readonly store: Store;
	readonly zoom: number;
	tol(px: number): number;
	transact<T>(label: string, fn: () => T): T;
	select(ids: Iterable<Id>): void;
	emit<K extends "sketch-candidate" | "sketch-unrecognized">(name: K, payload: EditorEvents[K]): void;
	snapMove(box: Box, exclude: ReadonlySet<Id>, off: boolean): { dx: number; dy: number; guides: Guide[] };
}

/** Modifier keys held when a stroke was finished (see `PointerInfo`). */
export interface SketchKeys {
	shift?: boolean;
	mod?: boolean;
}

/** Confidence at or above which a recognition replaces the sketch without asking. */
export const AUTO_APPLY_CONFIDENCE = 0.75;
/** Below this, the recognition is noise and is not even offered. */
const CANDIDATE_FLOOR = 0.25;
const MAX_STROKES = 12;
/** A shape's width or height snaps to a whole number of grid steps only when that changes it by less than this fraction. */
export const GRID_SIZE_SNAP_MAX_CHANGE = 0.25;
/** Screen pixels within which a sketched connector end binds to a shape. */
const BIND_PX = 12;

const gridOf = (v: number, grid: number): number => Math.round(v / grid) * grid;
/** `len` as a whole number of grid steps when that is within {@link GRID_SIZE_SNAP_MAX_CHANGE} of it, else unchanged. */
function gridLength(len: number, grid: number): number {
	const snapped = gridOf(len, grid);
	return snapped >= grid && Math.abs(snapped - len) < len * GRID_SIZE_SNAP_MAX_CHANGE ? snapped : len;
}

/**
 * Move `p` along the ray from `pivot` in unit direction `dir` until its dominant coordinate sits on the grid, so a
 * level or 45 degree line keeps its angle. Returns `p` when that would collapse or flip the line.
 */
function slideToGrid(pivot: Pt, dir: Pt, p: Pt, grid: number): Pt {
	const d = Math.abs(dir[0]) >= Math.abs(dir[1]) ? 0 : 1;
	const o = 1 - d;
	const t = (p[0] - pivot[0]) * dir[0] + (p[1] - pivot[1]) * dir[1];
	const v = gridOf(pivot[d] + t * dir[d], grid);
	const delta = v - pivot[d];
	if (delta * Math.sign(dir[d]) <= 0) return p;
	const out: [number, number] = [0, 0];
	out[d] = v;
	// Rounding the ratio keeps a 45 degree line exactly 45 degrees instead of off by float dust.
	out[o] = pivot[o]! + delta * (Math.round((dir[o]! / dir[d]!) * 1e9) / 1e9);
	return out;
}

/**
 * Smart sketch: strokes finished within a short pause of each other form one drawing, which is
 * passed to `@opal/canvas-recognize`. A confident result replaces the strokes with the clean element
 * in one undo step (undo brings the sketch back); an unsure one leaves the sketch alone and is
 * announced as a `sketch-candidate` event; ink no shape explains is announced as
 * `sketch-unrecognized`, so a host can ask a stronger recogniser.
 *
 * The clean element is beautified (near-circles and squares made regular, small tilts levelled, lines snapped to
 * 0/45/90 degrees; Shift forces it) and then placed like a shape drawn with the box tool: onto the grid when it is
 * on (size included, when that changes it little), otherwise onto the edges and centres of nearby shapes. Connector
 * ends bind to shapes first; free ends go to the grid.
 */
export class Sketch {
	private ids: Id[] = [];
	private force = false;
	private free = false;
	private timer = 0;

	constructor(
		private readonly ed: SketchHost,
		private readonly idleMs = 600,
	) {}

	/** Start fetching the recogniser so the first drawing is read without waiting for it. A failed fetch is tried again when a drawing is read. */
	warm(): Promise<void> {
		return loadRecognizer().then(
			() => undefined,
			() => undefined,
		);
	}

	/** Register a finished stroke; recognition runs after `idleMs` without another one. Shift forces regular shapes, Ctrl/Cmd skips snapping. */
	add(id: Id, keys: SketchKeys = {}): void {
		this.ids.push(id);
		void this.warm();
		this.force ||= keys.shift === true;
		this.free ||= keys.mod === true;
		window.clearTimeout(this.timer);
		if (this.ids.length >= MAX_STROKES) {
			this.flush();
			return;
		}
		this.timer = window.setTimeout(() => this.flush(), this.idleMs);
	}

	/** Forget pending strokes without recognising them. */
	reset(): void {
		window.clearTimeout(this.timer);
		this.ids = [];
		this.force = false;
		this.free = false;
	}

	/**
	 * Recognise the pending strokes now. Null when there are none, or while the recogniser is still arriving: the
	 * strokes are then read the moment it is in.
	 */
	flush(): Recognition | null {
		window.clearTimeout(this.timer);
		const recognize = recognizer;
		if (!recognize) {
			if (this.ids.length > 0) {
				void loadRecognizer().then(
					() => this.flush(),
					(err) => {
						this.reset();
						throw err;
					},
				);
			}
			return null;
		}
		const ids = this.ids;
		const { force, free } = this;
		this.ids = [];
		this.force = false;
		this.free = false;
		const strokes = ids.map((id) => this.ed.store.get(id)).filter((e): e is FreedrawElement => e?.type === "freedraw");
		if (strokes.length === 0) return null;
		const rec = recognize(
			strokes.map((s) => absolutePoints(s)),
			{ scale: this.ed.zoom },
		);
		const candidate: SketchCandidate = {
			elementIds: strokes.map((s) => s.id),
			recognition: rec,
			...(force ? { force } : {}),
			...(free ? { snap: false } : {}),
		};
		if (rec.kind !== "none" && rec.confidence >= AUTO_APPLY_CONFIDENCE) this.apply(candidate);
		else if (rec.kind !== "none" && rec.confidence >= CANDIDATE_FLOOR) this.ed.emit("sketch-candidate", candidate);
		else this.ed.emit("sketch-unrecognized", candidate);
		return rec;
	}

	/** Replace a candidate's strokes with the cleaned-up recognised element as a single undo step. Returns the new element. */
	apply(candidate: SketchCandidate): Element | null {
		const ed = this.ed;
		const strokes = candidate.elementIds
			.map((id) => ed.store.get(id))
			.filter((e): e is FreedrawElement => e?.type === "freedraw");
		const first = strokes[0];
		if (!first) return null;
		const rec = beautify(candidate.recognition, { force: candidate.force === true });
		const built = this.build(
			rec,
			candidate.recognition,
			first.style,
			new Set(candidate.elementIds),
			candidate.snap !== false,
		);
		if (!built) return null;
		const el = inFrame(ed.store.elements, built);
		ed.transact("Clean up sketch", () => {
			const gone = new Set(candidate.elementIds);
			ed.store.setElements([...ed.store.elements.filter((e) => !gone.has(e.id)), el]);
			ed.select([el.id]);
		});
		return el;
	}

	/** `clean` is the beautified recognition to draw; `raw` is what the pen drew, which connector ends bind by. */
	private build(
		clean: Recognition,
		raw: Recognition,
		strokeStyle: Style,
		exclude: ReadonlySet<Id>,
		snap: boolean,
	): Element | null {
		const d = this.ed.store.state.defaults;
		// The pencil's colour, width and dashing carry over; roughness, font and the rest are the board's defaults.
		const { stroke, strokeWidth, strokeStyle: dash, opacity } = strokeStyle;
		const style: Style = {
			...d.style,
			stroke,
			strokeWidth,
			strokeStyle: dash,
			opacity,
			fill: "transparent",
			fillStyle: "none",
		};
		switch (clean.kind) {
			case "rectangle":
			case "ellipse":
			case "diamond":
			case "triangle":
				return this.buildShape(clean.kind, clean.box, d, style, exclude, snap);
			case "line":
			case "arrow": {
				if (!clean.points || clean.points.length < 2 || !raw.points) return null;
				return this.buildConnector(clean, raw.points, d, style, exclude, snap);
			}
			default:
				return null;
		}
	}

	private buildShape(
		kind: "rectangle" | "ellipse" | "diamond" | "triangle",
		box: Box & { angle: number },
		d: Defaults,
		style: Style,
		exclude: ReadonlySet<Id>,
		snap: boolean,
	): Element {
		const ed = this.ed;
		const grid = snap ? ed.store.scene.settings.grid : null;
		let { x, y, w, h } = box;
		// A level shape grows or shrinks to whole grid steps about its centre when that is a small change.
		if (grid && box.angle === 0) {
			const nw = gridLength(w, grid);
			const nh = gridLength(h, grid);
			x += (w - nw) / 2;
			y += (h - nh) / 2;
			w = nw;
			h = nh;
		}
		const el = { ...createShape(kind, { x, y, w, h }, { ...d, style }), angle: box.angle };
		if (!snap) return el;
		// The same snapping the box tool uses: the grid when on, otherwise edges and centres of nearby shapes.
		const s = ed.snapMove(elementBounds(el), exclude, false);
		return s.dx === 0 && s.dy === 0 ? el : { ...el, x: el.x + s.dx, y: el.y + s.dy };
	}

	private buildConnector(
		clean: Recognition,
		rawPoints: readonly Point[],
		d: Defaults,
		style: Style,
		exclude: ReadonlySet<Id>,
		snap: boolean,
	): Element {
		const ed = this.ed;
		const els = ed.store.elements.filter((e) => !exclude.has(e.id));
		const tol = ed.tol(BIND_PX);
		const last = rawPoints.length - 1;
		const startTarget = findBindTarget(els, rawPoints[0]!, tol);
		const endTarget = findBindTarget(els, rawPoints[last]!, tol);

		let pts: Pt[] = (clean.points ?? rawPoints).map((p): Pt => [p[0], p[1]]);
		// A straight line the beautifier swung onto 0/45/90 degrees keeps that angle from here on.
		let angled =
			pts.length === 2 &&
			(pts[0]![0] !== rawPoints[0]![0] ||
				pts[0]![1] !== rawPoints[0]![1] ||
				pts[1]![0] !== rawPoints[1]![0] ||
				pts[1]![1] !== rawPoints[1]![1]);
		if (angled) {
			if (startTarget && endTarget) {
				// Both ends float on shapes, so the shapes decide the angle.
				pts = rawPoints.map((p): Pt => [p[0], p[1]]);
				angled = false;
			} else if (startTarget || endTarget) {
				// The bound end stays where it was drawn; the line keeps its length and new angle from there.
				const i = startTarget ? 0 : 1;
				const dx = rawPoints[i]![0] - pts[i]![0];
				const dy = rawPoints[i]![1] - pts[i]![1];
				pts = pts.map((p): Pt => [p[0] + dx, p[1] + dy]);
			}
		}
		const grid = snap ? ed.store.scene.settings.grid : null;
		if (grid) pts = this.gridEnds(pts, !startTarget, !endTarget, angled, grid);

		const head = clean.arrowHead;
		const conn = createConnector(
			pts,
			{ ...d, style },
			{
				routing: "straight",
				startHead: head === "start" || head === "both" ? "arrow" : "none",
				endHead: head === "end" || head === "both" ? "arrow" : "none",
			},
		);
		const bound = { ...conn, start: makeBinding(startTarget), end: makeBinding(endTarget) };
		const route = routeConnector(bound, (id) => els.find((e) => e.id === id));
		return { ...bound, ...route };
	}

	/** Free ends onto the grid; an angled straight line slides its free end along the line instead, so the angle survives. */
	private gridEnds(pts: Pt[], freeStart: boolean, freeEnd: boolean, angled: boolean, grid: number): Pt[] {
		const out = pts.map((p): Pt => [p[0], p[1]]);
		const last = out.length - 1;
		const snapPt = (p: Pt): Pt => [gridOf(p[0], grid), gridOf(p[1], grid)];
		if (!angled) {
			if (freeStart) out[0] = snapPt(out[0]!);
			if (freeEnd) out[last] = snapPt(out[last]!);
			return out;
		}
		const a = out[0]!;
		const b = out[1]!;
		const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
		if (len === 0) return out;
		const u: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
		if (freeStart && freeEnd) {
			const start = snapPt(a);
			out[0] = start;
			out[1] = slideToGrid(start, u, b, grid);
		} else if (freeEnd) {
			out[1] = slideToGrid(a, u, b, grid);
		} else if (freeStart) {
			out[0] = slideToGrid(b, [-u[0], -u[1]], a, grid);
		}
		return out;
	}
}
