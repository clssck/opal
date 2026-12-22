import { currentDocument, makeElement } from "@opal/dom";
import { workerFactory } from "#worker-factory";
import type { Id } from "@opal/canvas-model";
import type { RenderRequest, RenderStats, SceneDelta } from "./engine";
import type { FromWorker, ToWorker } from "./protocol";
import type { SvgExportOptions } from "./svg";

/**
 * Where the static layer is drawn. `WorkerHost` runs the engine in a Web Worker on an
 * OffscreenCanvas so input handling never waits on drawing; `MainHost` runs the same engine on
 * the main thread when workers or offscreen 2D canvases are unavailable. Both present each
 * finished frame on `canvas` and then call `onFrame`, so the caller can reset its CSS transform
 * atomically with the new pixels.
 */
export interface HostCallbacks {
	onFrame(req: RenderRequest, stats: RenderStats): void;
	/** The hand font arrived for text the scene draws; `epoch` is the engine's `fonts` count after it. */
	onFontsLoaded(epoch: number): void;
	onError(message: string): void;
}

export interface StaticHost {
	readonly kind: "worker" | "main";
	readonly canvas: HTMLCanvasElement;
	apply(delta: SceneDelta): void;
	setImage(assetId: Id, bitmap: ImageBitmap): void;
	/** Let go of an image the source evicted. Pictures that are still drawn come out as the placeholder until the source sends it again. */
	dropImage(assetId: Id): void;
	/** Fetch the hand font faces in `faces` (see `handFontFaces`) and redraw when they are in. */
	loadFonts(faces: number): void;
	render(req: RenderRequest): void;
	/** `exportSvg` of the scene the host mirrors, computed where the host draws. Rejects when the host goes away first. */
	exportSvg(opts: SvgExportOptions): Promise<string>;
	/** `exportThumbnail` of the scene the host mirrors: the SVG when it fits `maxBytes`, else a raster wrapped in an SVG. */
	exportThumbnail(opts: SvgExportOptions, maxBytes: number): Promise<string>;
	dispose(): void;
}

export function workerSupported(): boolean {
	return (
		typeof Worker !== "undefined" &&
		typeof OffscreenCanvas !== "undefined" &&
		typeof OffscreenCanvas.prototype.transferToImageBitmap === "function"
	);
}

/** An `exportSvg` call waiting for the worker's answer. */
interface SvgWaiter {
	resolve(svg: string): void;
	reject(error: Error): void;
}

class WorkerHost implements StaticHost {
	readonly kind = "worker";
	readonly canvas = makeElement(currentDocument(), "canvas");
	private readonly bitmaps = this.canvas.getContext("bitmaprenderer");
	private readonly requests = new Map<number, RenderRequest>();
	private readonly svgs = new Map<number, SvgWaiter>();
	private svgSeq = 0;
	private readonly handshake = Promise.withResolvers<void>();
	private started = false;

	constructor(
		private readonly worker: Worker,
		private readonly cb: HostCallbacks,
	) {
		worker.onmessage = (e: MessageEvent<FromWorker>) => {
			const m = e.data;
			if (m.t === "ready") {
				this.started = true;
				this.handshake.resolve();
			} else if (m.t === "frame") {
				const req = this.requests.get(m.rev);
				this.requests.delete(m.rev);
				if (req && this.bitmaps) {
					this.bitmaps.transferFromImageBitmap(m.bitmap);
					this.cb.onFrame(req, m.stats);
				} else {
					m.bitmap.close();
				}
			} else if (m.t === "svg") {
				this.svgs.get(m.id)?.resolve(m.svg);
				this.svgs.delete(m.id);
			} else if (m.t === "svg-error") {
				this.svgs.get(m.id)?.reject(new Error(m.message));
				this.svgs.delete(m.id);
			} else if (m.t === "fonts-loaded") {
				this.cb.onFontsLoaded(m.epoch);
			} else {
				this.fail(m.message);
			}
		};
		worker.onerror = (e) => this.fail(e.message);
	}

	/** Before the handshake a failure rejects it (caller falls back); afterwards it is reported. */
	private fail(message: string): void {
		this.rejectSvgs(message);
		if (this.started) this.cb.onError(message);
		else this.handshake.reject(new Error(message));
	}

	private rejectSvgs(message: string): void {
		for (const p of this.svgs.values()) p.reject(new Error(message));
		this.svgs.clear();
	}

	/** Resolves once the worker confirmed it can draw offscreen. */
	start(): Promise<void> {
		this.send({ t: "init" });
		return this.handshake.promise;
	}

	private send(msg: ToWorker, transfer: Transferable[] = []): void {
		this.worker.postMessage(msg, transfer);
	}

	apply(delta: SceneDelta): void {
		this.send({ t: "delta", delta });
	}

	setImage(assetId: Id, bitmap: ImageBitmap): void {
		this.send({ t: "image", assetId, bitmap });
	}

	dropImage(assetId: Id): void {
		this.send({ t: "drop-image", assetId });
	}

	loadFonts(faces: number): void {
		this.send({ t: "fonts", faces });
	}

	render(req: RenderRequest): void {
		this.requests.set(req.rev, req);
		this.send({ t: "render", req });
	}

	exportSvg(opts: SvgExportOptions): Promise<string> {
		const id = ++this.svgSeq;
		const pending = Promise.withResolvers<string>();
		this.svgs.set(id, pending);
		this.send({ t: "svg", id, opts });
		return pending.promise;
	}

	exportThumbnail(opts: SvgExportOptions, maxBytes: number): Promise<string> {
		const id = ++this.svgSeq;
		const pending = Promise.withResolvers<string>();
		this.svgs.set(id, pending);
		this.send({ t: "thumbnail", id, opts, maxBytes });
		return pending.promise;
	}

	dispose(): void {
		this.rejectSvgs("render host disposed");
		this.send({ t: "dispose" });
		this.worker.terminate();
		this.canvas.remove();
	}
}

/** Start a worker host; rejects when the worker cannot draw (caller falls back to `createMainHost`). */
export async function createWorkerHost(cb: HostCallbacks): Promise<StaticHost> {
	if (!workerFactory) return createMainHost(cb);
	const worker = workerFactory();
	const host = new WorkerHost(worker, cb);
	try {
		await host.start();
	} catch (err) {
		worker.terminate();
		throw err;
	}
	return host;
}

/**
 * The main-thread host, loaded on first use: it is only needed when the browser cannot draw in a worker, so its
 * engine stays out of the page's first download.
 */
export async function createMainHost(cb: HostCallbacks): Promise<StaticHost> {
	const { MainHost } = await import("./mainhost");
	return new MainHost(cb);
}
