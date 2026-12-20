import type { Element, Id, Scene } from "@opal/canvas-model";
import type { RenderRequest, RenderStats, SceneDelta } from "./engine";
import type { DrawableCache } from "./drawable";
import { ALL_FACES, handFontFaces, isHandFontLoaded, loadHandFont, onHandFontLoaded } from "./fonts";
import { createMainHost, createWorkerHost, workerSupported, type HostCallbacks, type StaticHost } from "./host";
import { ImageStore } from "./images";
import { paintOverlayItems } from "./overlay";
import { applyLocalTransform, paintOps, paintOutline, type PaintEnv } from "./paint";
import { themeColors, themeInk, type CanvasTheme } from "./palette";
import type { SvgExportOptions } from "./svg";
import type { OverlayItem, Viewport } from "./types";

export interface RendererOptions {
	/** Draw the static layer in a worker when supported. Default true. */
	worker?: boolean;
	/** Cap on device pixel ratio for idle frames. Default 2. */
	maxDpr?: number;
	/** Extra area rendered around the viewport, as a fraction of its size per side. Default 0.15. */
	overscan?: number;
	/** Idle time after the last viewport change before the full-quality frame. Default 100 ms. */
	settleMs?: number;
	theme?: CanvasTheme;
}

export interface RendererStats {
	host: "worker" | "main" | "pending";
	staticFrames: number;
	/** Duration of the last static frame, measured inside the host. */
	lastStaticMs: number;
	rasterBytes: number;
	/** Recent static frame durations, oldest first. */
	recentStaticMs: number[];
}

interface Presented {
	/** Scene position of the displayed bitmap's top-left corner and its zoom. */
	vp: Viewport;
	cssW: number;
	cssH: number;
	dpr: number;
	/** The viewport this frame was centred on (without overscan). */
	view: Viewport;
}

function sameIds(a: ReadonlySet<Id>, b: ReadonlySet<Id>): boolean {
	if (a.size !== b.size) return false;
	for (const id of a) if (!b.has(id)) return false;
	return true;
}

/**
 * Stacked canvases inside a container:
 * - the static layer (all scene elements), drawn by a `StaticHost` (worker or main thread) with
 *   some overscan; panning and zooming only change its CSS transform until the view settles, so
 *   per-frame cost does not depend on scene size;
 * - the interactive overlay (selection chrome, guides, and live elements such as drags and in-progress strokes), drawn
 *   on the main thread every animation frame it is dirty.
 */
export class Renderer {
	readonly stats: RendererStats = {
		host: "pending",
		staticFrames: 0,
		lastStaticMs: 0,
		rasterBytes: 0,
		recentStaticMs: [],
	};

	private readonly opts: Required<Omit<RendererOptions, "theme">>;
	private readonly overlay = document.createElement("canvas");
	private readonly overlayCtx = this.overlay.getContext("2d")!;
	private host: StaticHost | null = null;
	private hostStarting = false;
	private readonly known = new Map<Id, { el: Element; gen: number }>();
	private gen = 0;
	private orderIds: Id[] = [];
	private zIndex = new Map<Id, number>();
	private assets: Scene["assets"] | null = null;
	/** Ids of the assets image elements show; only these are decoded. */
	private usedAssets: ReadonlySet<Id> = new Set();
	private background = "#ffffff";
	private grid: number | null = null;
	private readonly images: ImageStore;
	private drawables: DrawableCache | null = null;
	private drawablesLoading = false;

	private vp: Viewport = { x: 0, y: 0, zoom: 1 };
	private cssW = 0;
	private cssH = 0;
	private gesture = false;
	private settleTimer = 0;
	private rafId = 0;
	private staticRev = 1;
	private presentedRev = 0;
	private inFlight = false;
	private inFlightRev = 0;
	/** The host's font count (`RenderStats.fonts`) as last announced by it, and as of the frame on screen: text drawn before the font arrived needs a new frame. */
	private fontsAnnounced = 0;
	private fontsDrawn = 0;
	private seq = 0;
	private presented: Presented | null = null;
	private overlayDirty = true;
	private overlayItems: readonly OverlayItem[] = [];
	private transient: readonly Element[] = [];
	private live = new Map<Id, number>();
	/** Element whose text the overlay omits while the editor shows a textarea over it. */
	private hideText: Id | null = null;
	private idleWaiters: (() => void)[] = [];
	private readonly resizeObserver: ResizeObserver;
	private disposed = false;
	private offFont: () => void;
	/** Hand font faces already asked of the current host. */
	private hostFaces = 0;
	private fontPrefetchTimer = 0;

	constructor(
		private readonly container: HTMLElement,
		options: RendererOptions = {},
	) {
		// A decoded image (first load, a sharper decode, or a glyph in the new ink after a theme switch) changes pixels on both layers.
		// The host mirrors the store: what it evicts or forgets the host drops too, and what a frame drew that the host lacks is decoded again.
		this.images = new ImageStore(
			(id, bitmap) => {
				this.host?.setImage(id, bitmap);
				this.invalidate();
			},
			{ onDrop: (id) => this.host?.dropImage(id) },
		);
		this.opts = {
			worker: options.worker ?? true,
			maxDpr: options.maxDpr ?? 2,
			overscan: options.overscan ?? 0.15,
			settleMs: options.settleMs ?? 100,
		};
		// Absolute children need a positioned container; keep whatever the host stylesheet chose.
		if (getComputedStyle(container).position === "static") container.style.position = "relative";
		container.style.overflow = "hidden";
		// A whiteboard is a bounded custom gesture surface: pan and pinch are handled by the editor.
		container.style.touchAction = "none";
		Object.assign(this.overlay.style, {
			position: "absolute",
			left: "0",
			top: "0",
			width: "100%",
			height: "100%",
			pointerEvents: "none",
		});
		container.append(this.overlay);
		this.setTheme(options.theme ?? "light");
		this.measure();
		this.resizeObserver = new ResizeObserver(() => {
			this.measure();
			this.staticRev++;
			this.schedule();
		});
		this.resizeObserver.observe(container);
		this.offFont = onHandFontLoaded((faces) => {
			this.prefetchRestOfFont();
			// A face that no element draws with changes no pixel.
			if ((faces & this.neededFaces()) === 0) return;
			if (this.drawables) this.drawables.fontRev++;
			this.overlayDirty = true;
			this.schedule();
		});
		void this.startHost();
	}

	get backend(): "worker" | "main" | "pending" {
		return this.stats.host;
	}

	// ------------------------------------------------------------------ host lifecycle

	private callbacks(): HostCallbacks {
		return {
			onFrame: (req, stats) => this.onFrame(req, stats),
			onFontsLoaded: (epoch) => {
				this.fontsAnnounced = Math.max(this.fontsAnnounced, epoch);
				this.schedule();
			},
			onError: () => void this.fallBackToMain(),
		};
	}

	private async startHost(): Promise<void> {
		if (this.hostStarting) return;
		this.hostStarting = true;
		let host: StaticHost | null = null;
		if (this.opts.worker && workerSupported()) {
			try {
				host = await createWorkerHost(this.callbacks());
			} catch {
				host = null;
			}
		}
		host ??= await createMainHost(this.callbacks());
		this.hostStarting = false;
		if (this.disposed) {
			host.dispose();
			return;
		}
		this.attachHost(host);
	}

	private async fallBackToMain(): Promise<void> {
		if (this.host?.kind === "main" || this.disposed || this.hostStarting) return;
		this.hostStarting = true;
		const old = this.host;
		this.host = null;
		old?.dispose();
		this.inFlight = false;
		this.presented = null;
		const host = await createMainHost(this.callbacks());
		this.hostStarting = false;
		if (this.disposed) {
			host.dispose();
			return;
		}
		this.attachHost(host);
	}

	private attachHost(host: StaticHost): void {
		this.host = host;
		this.stats.host = host.kind;
		for (const w of this.hostWaiters) w(host);
		this.hostWaiters = [];
		Object.assign(host.canvas.style, {
			position: "absolute",
			left: "0",
			top: "0",
			transformOrigin: "0 0",
			willChange: "transform",
			pointerEvents: "none",
		});
		this.container.insertBefore(host.canvas, this.overlay);
		const full: SceneDelta = {
			upsert: [...this.known.values()].map((k) => k.el),
			remove: [],
			order: this.orderIds,
			background: this.background,
			grid: this.grid,
			theme: this.theme,
		};
		host.apply(full);
		for (const [id, bitmap] of this.images.bitmaps()) host.setImage(id, bitmap);
		this.hostFaces = 0;
		this.fontsAnnounced = 0;
		this.fontsDrawn = 0;
		this.requestFonts(this.neededFaces());
		this.staticRev++;
		this.schedule();
	}

	private hostWaiters: ((host: StaticHost | null) => void)[] = [];

	/**
	 * `exportSvg` of the scene last given to `setScene`, minus asset bytes (the host mirrors elements only), computed
	 * by the render host so a large board does not hold up the main thread.
	 */
	exportSvg(opts: SvgExportOptions): Promise<string> {
		return this.onHost((host) => host.exportSvg(opts));
	}

	/**
	 * The scene as an SVG of at most `maxBytes` characters, computed by the render host: the vector export when it fits,
	 * otherwise a thumbnail-sized raster wrapped in an SVG with the same box.
	 */
	exportThumbnail(opts: SvgExportOptions, maxBytes: number): Promise<string> {
		return this.onHost((host) => host.exportThumbnail(opts, maxBytes));
	}

	/** Run `job` on the render host. Waits for the host to start and asks the replacement when the host falls back to the main thread meanwhile. */
	private async onHost<T>(job: (host: StaticHost) => Promise<T>): Promise<T> {
		for (;;) {
			let host = this.host;
			if (!host) {
				const started = Promise.withResolvers<StaticHost | null>();
				this.hostWaiters.push(started.resolve);
				host = await started.promise;
			}
			if (!host) throw new Error("renderer disposed");
			try {
				return await job(host);
			} catch (err) {
				if (this.host === host || this.disposed) throw err;
			}
		}
	}

	// ------------------------------------------------------------------ scene sync

	private theme: CanvasTheme = "light";

	/**
	 * Scene colours are mapped by the theme (`themeColors`) wherever they are painted; images are never filtered, so
	 * logos and photos look the same in every theme and only `currentColor` glyphs follow the theme's ink.
	 */
	setTheme(theme: CanvasTheme): void {
		if (theme === this.theme) return;
		this.theme = theme;
		this.images.setInk(themeInk(theme));
		if (!this.host) return;
		this.host.apply({ upsert: [], remove: [], theme });
		this.invalidate();
	}

	/** The hand font faces the scene's text draws with. */
	private neededFaces(): number {
		let faces = 0;
		for (const { el } of this.known.values()) faces |= handFontFaces(el);
		return faces;
	}

	/** Fetch `faces` for the overlay (this thread) and for the static layer's host. */
	private requestFonts(faces: number): void {
		if (faces === 0) return;
		if (!isHandFontLoaded(faces)) void loadHandFont(faces);
		const fresh = faces & ~this.hostFaces;
		if (fresh === 0) return;
		this.hostFaces |= fresh;
		this.host?.loadFonts(fresh);
	}

	/**
	 * Once a face is in, the others follow when the page is idle: a letter typed from one of them later (a Hungarian
	 * "ő" on a board without any) then finds its face already here and never shows in the fallback font.
	 */
	private prefetchRestOfFont(): void {
		if (this.fontPrefetchTimer !== 0 || isHandFontLoaded()) return;
		this.fontPrefetchTimer = window.setTimeout(() => {
			this.fontPrefetchTimer = 0;
			void loadHandFont().then(() => {
				if (!this.disposed) this.requestFonts(ALL_FACES);
			});
		}, 2000);
	}

	/** Mirror `scene` into the render host. Only changed elements are sent. */
	setScene(scene: Scene): void {
		const gen = ++this.gen;
		const upsert: Element[] = [];
		let fontFaces = 0;
		const used = new Set<Id>();
		for (const el of scene.elements) {
			if (el.type === "image") used.add(el.assetId);
			const prev = this.known.get(el.id);
			if (prev) {
				prev.gen = gen;
				if (prev.el === el) continue;
				prev.el = el;
			} else {
				this.known.set(el.id, { el, gen });
			}
			upsert.push(el);
			fontFaces |= handFontFaces(el);
		}
		const remove: Id[] = [];
		for (const [id, k] of this.known) {
			if (k.gen !== gen) {
				remove.push(id);
				this.known.delete(id);
				this.drawables?.delete(id);
			}
		}
		let orderChanged = scene.elements.length !== this.orderIds.length;
		if (!orderChanged) {
			for (let i = 0; i < scene.elements.length; i++) {
				if (scene.elements[i]!.id !== this.orderIds[i]) {
					orderChanged = true;
					break;
				}
			}
		}
		if (orderChanged) {
			this.orderIds = scene.elements.map((e) => e.id);
			this.zIndex = new Map(this.orderIds.map((id, i) => [id, i]));
		}
		const bgChanged = scene.settings.background !== this.background;
		const gridChanged = scene.settings.grid !== this.grid;
		this.background = scene.settings.background;
		this.grid = scene.settings.grid;
		if (scene.assets !== this.assets || !sameIds(used, this.usedAssets)) {
			this.assets = scene.assets;
			this.usedAssets = used;
			this.images.sync(scene.assets, used);
		}

		const touched = upsert.length > 0 || remove.length > 0 || orderChanged || bgChanged || gridChanged;
		if (!touched) return;
		if (this.host) {
			const delta: SceneDelta = { upsert, remove };
			if (orderChanged) delta.order = this.orderIds;
			if (bgChanged) delta.background = this.background;
			if (gridChanged) delta.grid = this.grid;
			this.host.apply(delta);
		}
		// Changes confined to live elements are drawn by the overlay; the static layer is unaffected once the overlay can draw them.
		const staticAffected =
			remove.length > 0 ||
			orderChanged ||
			bgChanged ||
			gridChanged ||
			upsert.some((el) => this.drawables === null || this.live.get(el.id) !== Infinity);
		if (staticAffected) this.staticRev++;
		if (fontFaces !== 0) this.requestFonts(fontFaces);
		if (this.live.size > 0) this.overlayDirty = true;
		this.schedule();
	}

	/**
	 * Elements the editor is dragging or resizing. The overlay draws them from the main thread every
	 * frame and the static layer leaves them out, so a drag never waits for the worker. Ids that
	 * leave the set stay on the overlay until the static layer shows their final state.
	 */
	setLive(ids: Iterable<Id>, hideTextOf: Id | null = null): void {
		this.hideText = hideTextOf;
		this.overlayDirty = true;
		const next = new Set(ids);
		if (hideTextOf) next.add(hideTextOf);
		let changed = false;
		for (const [id, until] of this.live) {
			if (!next.has(id) && until === Infinity) {
				this.staticRev++;
				this.live.set(id, this.staticRev);
				changed = true;
			}
		}
		for (const id of next) {
			if (this.live.get(id) !== Infinity) {
				this.live.set(id, Infinity);
				changed = true;
			}
		}
		if (!changed) {
			this.schedule();
			return;
		}
		this.staticRev++;
		this.overlayDirty = true;
		this.schedule();
	}

	/** Interactive chrome plus transient elements (e.g. the stroke being drawn) that are not in the scene. */
	setOverlay(items: readonly OverlayItem[], transient: readonly Element[] = []): void {
		this.overlayItems = items;
		this.drawables?.discardReplaced(this.transient, transient);
		this.transient = transient;
		this.overlayDirty = true;
		this.schedule();
	}

	// ------------------------------------------------------------------ viewport

	getViewport(): Viewport {
		return this.vp;
	}

	/**
	 * Move the camera. Between calls the static layer is only transformed; a full-quality frame is
	 * requested once calls stop for `settleMs`, or immediately with `immediate`.
	 */
	setViewport(vp: Viewport, options: { immediate?: boolean } = {}): void {
		if (vp.x === this.vp.x && vp.y === this.vp.y && vp.zoom === this.vp.zoom) return;
		this.vp = vp;
		this.overlayDirty = true;
		clearTimeout(this.settleTimer);
		if (options.immediate) {
			this.gesture = false;
		} else {
			this.gesture = true;
			this.settleTimer = window.setTimeout(() => {
				this.gesture = false;
				this.schedule();
			}, this.opts.settleMs);
		}
		this.schedule();
	}

	/** Force the overlay and static layer to redraw. */
	invalidate(): void {
		this.staticRev++;
		this.overlayDirty = true;
		this.schedule();
	}

	/** Resolves when the static layer shows the latest scene and viewport at full quality. */
	whenIdle(): Promise<void> {
		if (this.isIdle()) return Promise.resolve();
		const { promise, resolve } = Promise.withResolvers<void>();
		this.idleWaiters.push(resolve);
		this.schedule();
		return promise;
	}

	// ------------------------------------------------------------------ frame loop

	private measure(): void {
		const r = this.container.getBoundingClientRect();
		this.cssW = Math.max(1, Math.round(r.width));
		this.cssH = Math.max(1, Math.round(r.height));
		const dpr = Math.min(window.devicePixelRatio || 1, this.opts.maxDpr);
		this.overlay.width = Math.round(this.cssW * dpr);
		this.overlay.height = Math.round(this.cssH * dpr);
		this.overlayDirty = true;
	}

	private schedule(): void {
		if (!this.rafId && !this.disposed) this.rafId = requestAnimationFrame(() => this.tick());
	}

	private idleDpr(): number {
		return Math.min(window.devicePixelRatio || 1, this.opts.maxDpr);
	}

	private covers(p: Presented): boolean {
		const vp = this.vp;
		const s = vp.zoom / p.vp.zoom;
		if (s < 0.5 || s > 2) return false;
		const right = p.vp.x + p.cssW / p.vp.zoom;
		const bottom = p.vp.y + p.cssH / p.vp.zoom;
		return (
			vp.x >= p.vp.x && vp.y >= p.vp.y && vp.x + this.cssW / vp.zoom <= right && vp.y + this.cssH / vp.zoom <= bottom
		);
	}

	private needsStatic(): boolean {
		const p = this.presented;
		if (!p || this.presentedRev < this.staticRev || this.fontsDrawn < this.fontsAnnounced) return true;
		if (this.gesture) return !this.covers(p);
		return p.dpr !== this.idleDpr() || p.view.x !== this.vp.x || p.view.y !== this.vp.y || p.view.zoom !== this.vp.zoom;
	}

	private isIdle(): boolean {
		return !!this.host && !this.inFlight && !this.gesture && !this.needsStatic();
	}

	private tick(): void {
		this.rafId = 0;
		if (this.disposed) return;
		this.applyStaticTransform();
		if (this.host && !this.inFlight && this.needsStatic()) this.requestStatic();
		if (this.overlayDirty) this.paintOverlay();
		if (this.isIdle() && this.idleWaiters.length > 0) {
			const waiters = this.idleWaiters;
			this.idleWaiters = [];
			for (const w of waiters) w();
		}
	}

	private requestStatic(): void {
		const host = this.host;
		if (!host) return;
		const dpr = this.gesture ? 1 : this.idleDpr();
		const zoom = this.vp.zoom;
		const mx = Math.ceil(this.cssW * this.opts.overscan);
		const my = Math.ceil(this.cssH * this.opts.overscan);
		const cssW = this.cssW + mx * 2;
		const cssH = this.cssH + my * 2;
		const live: Id[] = [];
		// Until the drawing code is here the overlay cannot draw them, so the static layer keeps them: an element never vanishes mid-drag.
		if (this.drawables) for (const [id, until] of this.live) if (until === Infinity) live.push(id);
		const req: RenderRequest = {
			rev: ++this.seq,
			viewport: { x: this.vp.x - mx / zoom, y: this.vp.y - my / zoom, zoom },
			width: Math.round(cssW * dpr),
			height: Math.round(cssH * dpr),
			dpr,
			live,
		};
		this.inFlight = true;
		this.inFlightRev = this.staticRev;
		this.pendingView = { ...this.vp };
		host.render(req);
	}

	/** The viewport the request in flight was made for. */
	private pendingView: Viewport = { x: 0, y: 0, zoom: 1 };

	private onFrame(req: RenderRequest, stats: RenderStats): void {
		this.inFlight = false;
		this.images.drawn(stats.images);
		this.presentedRev = this.inFlightRev;
		this.fontsDrawn = stats.fonts;
		this.presented = {
			vp: req.viewport,
			cssW: req.width / req.dpr,
			cssH: req.height / req.dpr,
			dpr: req.dpr,
			view: this.pendingView,
		};
		const canvas = this.host!.canvas;
		canvas.style.width = `${this.presented.cssW}px`;
		canvas.style.height = `${this.presented.cssH}px`;
		this.applyStaticTransform();
		for (const [id, until] of this.live) if (until !== Infinity && until <= this.presentedRev) this.live.delete(id);
		this.overlayDirty = true;
		const s = this.stats;
		s.staticFrames++;
		if (s.staticFrames === 1) this.warm();
		s.lastStaticMs = stats.ms;
		s.rasterBytes = stats.rasterBytes;
		s.recentStaticMs.push(stats.ms);
		if (s.recentStaticMs.length > 240) s.recentStaticMs.shift();
		this.schedule();
	}

	/** Move/scale the presented bitmap so it lines up with the current viewport (compositor only). */
	private applyStaticTransform(): void {
		const p = this.presented;
		if (!p || !this.host) return;
		const s = this.vp.zoom / p.vp.zoom;
		const tx = (p.vp.x - this.vp.x) * this.vp.zoom;
		const ty = (p.vp.y - this.vp.y) * this.vp.zoom;
		this.host.canvas.style.transform =
			s === 1 ? `translate(${tx}px, ${ty}px)` : `translate(${tx}px, ${ty}px) scale(${s})`;
	}

	/**
	 * The drawing code (rough and freehand strokes, labels) is a chunk of its own: the overlay needs it only for elements
	 * being edited or previewed. It is requested right after the first static frame. Until it arrives, elements being
	 * edited stay on the static layer (see `requestStatic`) and a transient preview (an element not yet in the
	 * scene) shows as a plain outline (`paintOutline`); the first need starts the fetch if nothing has.
	 */
	warm(): void {
		if (this.drawablesLoading || this.disposed) return;
		this.drawablesLoading = true;
		void import("./drawable").then(
			(m) => {
				if (this.disposed) return;
				this.drawables = new m.DrawableCache();
				// Elements being edited were kept on the static layer meanwhile; now the overlay draws them and the static layer leaves them out.
				if (this.live.size > 0) this.staticRev++;
				this.overlayDirty = true;
				this.schedule();
			},
			() => {
				this.drawablesLoading = false;
			},
		);
	}

	// ------------------------------------------------------------------ overlay

	private paintOverlay(): void {
		this.overlayDirty = false;
		const ctx = this.overlayCtx;
		const dpr = this.overlay.width / this.cssW;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
		const color = themeColors(this.theme);
		const env: PaintEnv = { background: color ? color(this.background) : this.background, images: this.images, color };
		const k = this.vp.zoom * dpr;

		const drawn: Element[] = [];
		for (const id of this.live.keys()) {
			const el = this.known.get(id)?.el;
			if (el) drawn.push(el);
		}
		drawn.sort((a, b) => (this.zIndex.get(a.id) ?? 0) - (this.zIndex.get(b.id) ?? 0));
		drawn.push(...this.transient);
		const drawables = this.drawables;
		if (!drawables) {
			if (drawn.length > 0) this.warm();
			// Elements being edited are still on the static layer; a preview that is not in the scene has nothing yet, so it shows as an outline.
			for (const el of this.transient) {
				ctx.setTransform(k, 0, 0, k, -this.vp.x * k, -this.vp.y * k);
				paintOutline(ctx, el, env);
			}
		} else {
			for (const el of drawn) {
				ctx.setTransform(k, 0, 0, k, -this.vp.x * k, -this.vp.y * k);
				ctx.save();
				const frame = el.frameId ? this.known.get(el.frameId)?.el : undefined;
				if (frame?.type === "frame") {
					applyLocalTransform(ctx, frame);
					ctx.beginPath();
					ctx.rect(0, 0, frame.w, frame.h);
					ctx.clip();
					ctx.setTransform(k, 0, 0, k, -this.vp.x * k, -this.vp.y * k);
				}
				applyLocalTransform(ctx, el);
				ctx.globalAlpha = el.style.opacity;
				const drawable = drawables.get(el);
				paintOps(
					ctx,
					el.id === this.hideText ? { ...drawable, ops: drawable.ops.filter((o) => o.kind !== "text") } : drawable,
					env,
				);
				ctx.restore();
			}
		}

		paintOverlayItems(
			{ ctx, width: this.cssW, height: this.cssH, dpr, viewport: this.vp, lookup: (id) => this.known.get(id)?.el },
			this.overlayItems,
		);
	}

	// ------------------------------------------------------------------ teardown

	dispose(): void {
		this.disposed = true;
		cancelAnimationFrame(this.rafId);
		clearTimeout(this.settleTimer);
		clearTimeout(this.fontPrefetchTimer);
		this.resizeObserver.disconnect();
		this.offFont();
		this.host?.dispose();
		this.images.dispose();
		this.overlay.remove();
		for (const w of this.idleWaiters) w();
		this.idleWaiters = [];
		for (const w of this.hostWaiters) w(null);
		this.hostWaiters = [];
	}
}
