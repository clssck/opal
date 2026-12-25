import { currentDocument, makeElement } from "@opal/dom";
import type { Id } from "@opal/canvas-model";
import { Canvas2DBackend } from "./canvas2d";
import { StaticEngine, type RenderRequest } from "./engine";
import { loadHandFont, onHandFontLoaded } from "./fonts";
import type { HostCallbacks, StaticHost } from "./host";
import type { SvgExportOptions } from "./svg";

/**
 * The static layer drawn on the main thread, for browsers without workers or offscreen 2D canvases and after a worker
 * failed. Loaded by `createMainHost` only then, so the engine stays out of the page's first download.
 */
export class MainHost implements StaticHost {
	readonly kind = "main";
	readonly canvas = makeElement(currentDocument(), "canvas");
	private readonly engine = new StaticEngine(new Canvas2DBackend(this.canvas));
	private readonly offFonts = onHandFontLoaded((faces) => {
		if (this.engine.fontsChanged(faces)) this.cb.onFontsLoaded(this.engine.fonts);
	});

	constructor(private readonly cb: HostCallbacks) {}

	apply(delta: Parameters<StaticHost["apply"]>[0]): void {
		this.engine.apply(delta);
	}

	setImage(assetId: Id, bitmap: ImageBitmap): void {
		this.engine.setImage(assetId, bitmap);
	}

	dropImage(assetId: Id): void {
		this.engine.dropImage(assetId);
	}

	loadFonts(faces: number): void {
		void loadHandFont(faces);
	}

	render(req: RenderRequest): void {
		const stats = this.engine.render(req);
		this.cb.onFrame(req, stats);
	}

	exportSvg(opts: SvgExportOptions): Promise<string> {
		return Promise.resolve(this.engine.exportSvg(opts));
	}

	exportThumbnail(opts: SvgExportOptions, maxBytes: number): Promise<string> {
		return this.engine.exportThumbnail(opts, maxBytes);
	}

	dispose(): void {
		this.offFonts();
		this.engine.dispose();
		this.canvas.remove();
	}
}
