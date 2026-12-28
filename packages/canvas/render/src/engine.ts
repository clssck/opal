import type { Box, Element, FrameElement, Id, Scene } from "@opal/canvas-model";
import type { StaticBackend } from "./backend";
import { DrawableCache } from "./drawable";
import { handFontFaces } from "./fonts";
import { elementBounds } from "@opal/canvas-model";
import type { ImageSource } from "./paint";
import { themeBackground, themeColors, type CanvasTheme } from "./palette";
import { RasterCache } from "./raster";
import { SpatialIndex } from "./spatial";
import { exportSvg, type SvgExportOptions } from "./svg";
import { exportThumbnail } from "./thumbnail";
import type { VisibleItem, Viewport } from "./types";

/**
 * Backend-independent half of the static layer. It mirrors the scene (kept in sync by deltas, so
 * it can live in a worker), keeps the spatial index and caches, and turns a render request into
 * a culled, z-ordered `StaticFrame` for the backend.
 */

export interface SceneDelta {
	/** Elements that are new or changed since the last delta. */
	upsert: Element[];
	remove: Id[];
	/** Full z-order, present only when it changed. */
	order?: Id[];
	background?: string;
	grid?: number | null;
	/** How scene colours are mapped for the canvas (images are never recoloured). */
	theme?: CanvasTheme;
}

export interface RenderRequest {
	/** Echoed back with the frame so the host can tell which state it shows. */
	rev: number;
	/** Scene position of the surface's top-left pixel; `zoom` in CSS pixels per scene unit. */
	viewport: Viewport;
	/** Surface size in device pixels. */
	width: number;
	height: number;
	dpr: number;
	/** Elements to leave out because the host draws them itself (live drags). */
	live: readonly Id[];
}

export interface RenderStats {
	/** Milliseconds spent in `render`. */
	ms: number;
	/** Elements drawn / skipped as too small to see. */
	drawn: number;
	tiny: number;
	rasterHits: number;
	rasterMisses: number;
	rasterBytes: number;
	/** How many times the hand font arrived for text the scene draws (`fontsChanged`) before this frame was drawn. */
	fonts: number;
	/** Images the frame drew, as asset id and the long side in device pixels they were drawn at; ones with no bitmap included. */
	images: [Id, number][];
}

/** Elements smaller than this on screen (CSS px, both dimensions) are not worth drawing. */
const TINY_PX = 0.75;

/**
 * Conservative scene box for culling, computed from geometry alone so a 2,000-element scene can
 * be indexed without building a single drawable. It over-covers stroke wobble, arrow heads and
 * labels that stick out of the element box; exact drawable bounds are only needed per drawn item.
 */
export function indexBox(el: Element): Box {
	const b = elementBounds(el);
	let pad = 12 + el.style.strokeWidth * 2 + el.style.roughness * 4;
	if (el.type === "connector") pad += 40 + el.style.fontSize * 2;
	else if (el.type === "frame") pad += 28;
	else if (el.type === "image") pad += el.style.fontSize * 2 + 12;
	else if (el.type === "freedraw") pad += el.style.strokeWidth * 3;
	return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
}

/** Close a bitmap; other image sources (canvases) hold nothing to release. */
function closeImage(image: CanvasImageSource): void {
	if ("close" in image) image.close();
}

export class StaticEngine {
	private readonly elements = new Map<Id, Element>();
	private z = new Map<Id, number>();
	private readonly index = new SpatialIndex();
	private readonly drawables = new DrawableCache();
	private readonly rasters = new RasterCache();
	private readonly images = new Map<Id, CanvasImageSource>();
	/** Long side in device pixels each asset was drawn at by the frame in progress (or last drawn), missing ones included. */
	private readonly drawnImages = new Map<Id, number>();
	private readonly imageSource: ImageSource = {
		get: (id, px = 0) => {
			this.drawnImages.set(id, Math.max(px, this.drawnImages.get(id) ?? 0));
			return this.images.get(id);
		},
	};
	private background = "#ffffff";
	private grid: number | null = null;
	private theme: CanvasTheme = "light";
	private fontEpoch = 0;

	/** `ownsImages`: the bitmaps given to `setImage` are this engine's own (copies), so it closes them when it lets go. */
	constructor(
		private readonly backend: StaticBackend,
		private readonly ownsImages = false,
	) {}

	apply(delta: SceneDelta): void {
		for (const id of delta.remove) {
			this.elements.delete(id);
			this.index.remove(id);
			this.drawables.delete(id);
			this.rasters.delete(id);
		}
		for (const el of delta.upsert) {
			this.elements.set(el.id, el);
			this.index.set(el.id, indexBox(el));
		}
		if (delta.order) this.z = new Map(delta.order.map((id, i) => [id, i]));
		if (delta.background !== undefined) this.background = delta.background;
		if (delta.grid !== undefined) this.grid = delta.grid;
		if (delta.theme !== undefined) this.theme = delta.theme;
	}

	/** Show `image` for `assetId`. An engine that owns its bitmaps (the worker holds clones) closes the one it replaces. */
	setImage(assetId: Id, image: CanvasImageSource): void {
		const old = this.images.get(assetId);
		this.images.set(assetId, image);
		if (this.ownsImages && old && old !== image) closeImage(old);
	}

	/** Stop showing `assetId` (the source evicted it); the next frame draws the placeholder and reports it as wanted. */
	dropImage(assetId: Id): void {
		const old = this.images.get(assetId);
		this.images.delete(assetId);
		if (this.ownsImages && old) closeImage(old);
	}

	/**
	 * Hand font faces arrived: text that draws with them changed layout, so every cached drawable and raster is stale.
	 * Returns false (and leaves the caches alone) when no element draws with those faces.
	 */
	fontsChanged(faces: number): boolean {
		let used = false;
		for (const el of this.elements.values()) {
			if (handFontFaces(el) & faces) {
				used = true;
				break;
			}
		}
		if (used) {
			this.fontEpoch++;
			this.drawables.fontRev++;
			this.rasters.clear();
		}
		return used;
	}

	/** Counts the `fontsChanged` calls that found text drawn with the faces; a frame reports the count it was drawn at. */
	get fonts(): number {
		return this.fontEpoch;
	}

	render(req: RenderRequest): RenderStats {
		const t0 = performance.now();
		this.drawnImages.clear();
		const k = req.viewport.zoom * req.dpr;
		const view: Box = { x: req.viewport.x, y: req.viewport.y, w: req.width / k, h: req.height / k };
		const live = new Set(req.live);
		const ids = this.index.query(view).filter((id) => !live.has(id));
		ids.sort((p, q) => (this.z.get(p) ?? 0) - (this.z.get(q) ?? 0));

		const items: VisibleItem[] = [];
		let tiny = 0;
		const tinyScene = TINY_PX / req.viewport.zoom;
		for (const id of ids) {
			const el = this.elements.get(id);
			if (!el) continue;
			const drawable = this.drawables.get(el);
			if (drawable.bounds.w < tinyScene && drawable.bounds.h < tinyScene) {
				tiny++;
				continue;
			}
			let clip: FrameElement | undefined;
			if (el.frameId) {
				const frame = this.elements.get(el.frameId);
				if (frame?.type === "frame") clip = frame;
			}
			items.push(clip ? { el, drawable, clip } : { el, drawable });
		}

		const hits0 = this.rasters.hits;
		const miss0 = this.rasters.misses;
		const color = themeColors(this.theme);
		const background = themeBackground(this.theme, this.background);
		this.backend.draw({
			viewport: req.viewport,
			dpr: req.dpr,
			width: req.width,
			height: req.height,
			background,
			grid: this.grid,
			items,
			rasters: this.rasters,
			images: this.imageSource,
			env: { background, images: this.imageSource, color },
		});
		return {
			images: [...this.drawnImages],
			ms: performance.now() - t0,
			drawn: items.length,
			tiny,
			rasterHits: this.rasters.hits - hits0,
			rasterMisses: this.rasters.misses - miss0,
			rasterBytes: this.rasters.stats().bytes,
			fonts: this.fontEpoch,
		};
	}

	/** The mirrored scene: elements in z-order, no asset bytes, so pictures come out as the dashed placeholder. */
	private mirrorScene(): Scene {
		const elements = [...this.elements.values()].sort((p, q) => (this.z.get(p.id) ?? 0) - (this.z.get(q.id) ?? 0));
		return {
			kind: "mewdraw",
			version: 1,
			elements,
			assets: {},
			settings: { background: this.background, grid: this.grid },
		};
	}

	/**
	 * `exportSvg` of the mirrored scene. The mirror carries no asset bytes, so pictures come out as the dashed
	 * placeholder `exportSvg` draws for an asset without inline data.
	 */
	exportSvg(opts: SvgExportOptions): string {
		return exportSvg(this.mirrorScene(), opts);
	}

	/** `exportThumbnail` of the mirrored scene (see `exportSvg` for pictures). */
	exportThumbnail(opts: SvgExportOptions, maxBytes: number): Promise<string> {
		return exportThumbnail(this.mirrorScene(), opts, maxBytes);
	}

	get elementCount(): number {
		return this.elements.size;
	}

	dispose(): void {
		// Deleting the current entry while iterating a Map is safe.
		for (const id of this.images.keys()) this.dropImage(id);
		this.backend.dispose();
		this.rasters.clear();
		this.drawables.clear();
		this.elements.clear();
		this.index.clear();
	}
}
