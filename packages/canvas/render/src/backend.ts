import type { PaintEnv, ImageSource } from "./paint";
import type { RasterCache } from "./raster";
import type { VisibleItem, Viewport } from "./types";

/**
 * The seam between the scene engine and whatever actually draws the static layer.
 *
 * `StaticEngine` (engine.ts) owns everything that is independent of the graphics API: the element
 * mirror, spatial index, viewport culling, z-order, frame clipping, the drawable cache and the
 * raster cache. Each frame it hands a `StaticFrame` to a `StaticBackend`, which only has to put
 * pixels on `surface`. `Canvas2DBackend` is the baseline and the fallback; a WebGPU backend
 * implements the same two methods, reading `frame.items` (already culled and z-ordered, with
 * each element's backend-neutral `Drawable`) and optionally `frame.rasters` for per-element
 * pixel caches that it can upload as textures keyed by (element id, drawable, scale bucket).
 *
 * Nothing above this interface (editor, hit-testing, text measurement, SVG/PNG export) depends
 * on the backend: they use `Drawable`, `layoutText` and the geometry module directly.
 *
 * Backends may run inside the render worker, so they must not touch the DOM beyond the surface.
 */
export interface StaticFrame {
	/** Scene position of the surface's top-left pixel and CSS pixels per scene unit. */
	viewport: Viewport;
	/** Device pixels per CSS pixel for this frame (1 while a gesture is active). */
	dpr: number;
	/** Surface size in device pixels. */
	width: number;
	height: number;
	background: string;
	/** Grid spacing in scene units, or null. */
	grid: number | null;
	/** Visible elements in z-order, back to front, live elements already excluded. */
	items: readonly VisibleItem[];
	rasters: RasterCache;
	images: ImageSource;
	/** Colours/images context for painting `Drawable` ops. */
	env: PaintEnv;
}

export interface StaticBackend {
	readonly name: string;
	/** Where the frame ends up; the host presents it (blit, transfer to ImageBitmap, ...). */
	readonly surface: OffscreenCanvas | HTMLCanvasElement;
	draw(frame: StaticFrame): void;
	dispose(): void;
}
