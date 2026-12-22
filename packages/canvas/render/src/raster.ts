import { currentDocument, makeElement } from "@opal/dom";
import type { Id } from "@opal/canvas-model";
import { paintOps, type Ctx2D, type PaintEnv } from "./paint";
import type { Drawable, Rect } from "./types";

/**
 * Per-element raster cache. Rough/sketchy drawables and freedraw outlines are expensive to
 * stroke, so each is painted once into its own canvas at a zoom bucket and then blitted. An
 * entry is valid for as long as the element's `Drawable` object is the same (moves and
 * rotations reuse it) and the background colour used for knock-outs and the colour mapping are unchanged.
 *
 * Backends other than Canvas2D can treat entries as a texture atlas source: `canvas` holds the
 * pixels and `bounds` is the element-local rectangle they cover.
 */

export type RasterCanvas = OffscreenCanvas | HTMLCanvasElement;

export interface RasterEntry {
	canvas: RasterCanvas;
	/** Element-local rectangle covered by the canvas. */
	bounds: Rect;
	/** Device pixels per local unit the canvas was painted at (a bucket boundary). */
	scale: number;
	bytes: number;
}

interface Slot extends RasterEntry {
	drawable: Drawable;
	background: string;
	color: PaintEnv["color"];
}

const MAX_PIXELS = 4096 * 4096;

/** Smallest half-octave scale that is at least `scale`: rasters are only ever downscaled when blitted. */
export function scaleBucket(scale: number): number {
	return 2 ** (Math.ceil(Math.log2(Math.max(scale, 1e-3)) * 2 - 1e-6) / 2);
}

function createCanvas(w: number, h: number): RasterCanvas {
	if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
	const c = makeElement(currentDocument(), "canvas");
	c.width = w;
	c.height = h;
	return c;
}

export interface RasterStats {
	entries: number;
	bytes: number;
	hits: number;
	misses: number;
}

export class RasterCache {
	private readonly slots = new Map<string, Slot>();
	private bytes = 0;
	hits = 0;
	misses = 0;

	constructor(private readonly budgetBytes = 64 * 1024 * 1024) {}

	/**
	 * Raster of `drawable` for element `id` good for blitting at `scale` device pixels per local
	 * unit, or null when it would be too large to cache (draw directly instead).
	 */
	get(id: Id, drawable: Drawable, scale: number, env: PaintEnv): RasterEntry | null {
		const bucket = scaleBucket(scale);
		const key = `${id}@${Math.round(Math.log2(bucket) * 2)}`;
		const slot = this.slots.get(key);
		if (slot && slot.drawable === drawable && slot.background === env.background && slot.color === env.color) {
			this.slots.delete(key);
			this.slots.set(key, slot);
			this.hits++;
			return slot;
		}
		if (slot) this.drop(key, slot);
		const b = drawable.bounds;
		const w = Math.max(1, Math.ceil(b.w * bucket));
		const h = Math.max(1, Math.ceil(b.h * bucket));
		if (w * h > MAX_PIXELS) return null;
		this.misses++;
		const canvas = createCanvas(w, h);
		const ctx: Ctx2D | null = canvas.getContext("2d");
		if (!ctx) return null;
		ctx.scale(w / b.w, h / b.h);
		ctx.translate(-b.x, -b.y);
		paintOps(ctx, drawable, env);
		const entry: Slot = {
			canvas,
			bounds: b,
			scale: bucket,
			bytes: w * h * 4,
			drawable,
			background: env.background,
			color: env.color,
		};
		this.slots.set(key, entry);
		this.bytes += entry.bytes;
		this.evict();
		return entry;
	}

	/** Forget every raster of an element (it was deleted). */
	delete(id: Id): void {
		const prefix = `${id}@`;
		for (const [key, slot] of this.slots) if (key.startsWith(prefix)) this.drop(key, slot);
	}

	clear(): void {
		this.slots.clear();
		this.bytes = 0;
	}

	stats(): RasterStats {
		return { entries: this.slots.size, bytes: this.bytes, hits: this.hits, misses: this.misses };
	}

	private drop(key: string, slot: Slot): void {
		this.slots.delete(key);
		this.bytes -= slot.bytes;
	}

	/** Least recently used first; Map iteration order is insertion order and hits re-insert. */
	private evict(): void {
		if (this.bytes <= this.budgetBytes) return;
		for (const [key, slot] of this.slots) {
			if (this.bytes <= this.budgetBytes) break;
			this.drop(key, slot);
		}
	}
}
