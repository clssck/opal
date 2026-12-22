/// <reference lib="webworker" />
import { Canvas2DBackend } from "./canvas2d";
import { StaticEngine } from "./engine";
import { loadHandFont, onHandFontLoaded } from "./fonts";
import type { FromWorker, ToWorker } from "./protocol";

/**
 * Static-layer render worker. It owns an `OffscreenCanvas`, a `StaticEngine` mirroring the scene,
 * and hands each finished frame back as an `ImageBitmap` so the main thread can show it in the
 * same task that moves the layer's CSS transform (no flash between old and new frame).
 */

let engine: StaticEngine | null = null;
let surface: OffscreenCanvas | null = null;

function post(message: FromWorker, transfer: Transferable[] = []): void {
	self.postMessage(message, { transfer });
}

// A face nothing in the scene draws with changes no pixel; the main thread only hears about faces the scene uses.
onHandFontLoaded((faces) => {
	if (engine?.fontsChanged(faces)) post({ t: "fonts-loaded", epoch: engine.fonts });
});

self.onmessage = (event: MessageEvent<ToWorker>) => {
	const msg = event.data;
	try {
		switch (msg.t) {
			case "init": {
				surface = new OffscreenCanvas(1, 1);
				if (!surface.getContext("2d", { alpha: false }) || typeof surface.transferToImageBitmap !== "function") {
					post({ t: "error", message: "OffscreenCanvas 2d is not supported in workers" });
					return;
				}
				engine = new StaticEngine(new Canvas2DBackend(surface), true);
				post({ t: "ready" });
				return;
			}
			case "delta":
				engine?.apply(msg.delta);
				return;
			case "image":
				engine?.setImage(msg.assetId, msg.bitmap);
				return;
			case "drop-image":
				engine?.dropImage(msg.assetId);
				return;
			case "fonts":
				void loadHandFont(msg.faces);
				return;
			case "render": {
				if (!engine || !surface) return;
				const stats = engine.render(msg.req);
				const bitmap = surface.transferToImageBitmap();
				post({ t: "frame", rev: msg.req.rev, bitmap, stats }, [bitmap]);
				return;
			}
			case "svg":
				if (engine) post({ t: "svg", id: msg.id, svg: engine.exportSvg(msg.opts) });
				return;
			case "thumbnail":
				engine?.exportThumbnail(msg.opts, msg.maxBytes).then(
					(svg) => post({ t: "svg", id: msg.id, svg }),
					(err) => post({ t: "svg-error", id: msg.id, message: err instanceof Error ? err.message : String(err) }),
				);
				return;
			case "dispose":
				engine?.dispose();
				engine = null;
				self.close();
				return;
		}
	} catch (err) {
		post({ t: "error", message: err instanceof Error ? err.message : String(err) });
	}
};
