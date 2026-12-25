import { currentDocument, makeElement } from "@opal/dom";
import { usedAssetIds, type Scene } from "@opal/canvas-model";
import { layoutExport, type ExportOptions } from "./exportCommon";
import { elementUsesHandFont, loadHandFont } from "./fonts";
import { ImageStore } from "./images";
import type { Ctx2D } from "./paint";
import { paintSceneElements } from "./paintScene";

export interface PngExportOptions extends ExportOptions {
	/** Pixels per scene unit. Default 2; reduced automatically to stay under browser canvas limits. */
	scale?: number;
}
const MAX_SIDE = 16384;
const MAX_AREA = 120_000_000;

/** Rasterise the scene (or chosen elements) to a PNG with the same drawables as the canvas. */
export async function exportPng(scene: Scene, opts: PngExportOptions = {}): Promise<Blob> {
	const layout = layoutExport(scene, opts);
	if (layout.elements.some(elementUsesHandFont)) await loadHandFont();
	// An export draws every picture once, synchronously, at the final size: decode all of them in full and keep them.
	const images = new ImageStore(undefined, { budgetBytes: Infinity, initialPx: Infinity });
	images.setInk(layout.ink);
	images.sync(scene.assets, usedAssetIds(layout.elements));
	await images.ready();

	const { box } = layout;
	let scale = opts.scale ?? 2;
	scale = Math.min(scale, MAX_SIDE / box.w, MAX_SIDE / box.h, Math.sqrt(MAX_AREA / (box.w * box.h)));
	const width = Math.max(1, Math.round(box.w * scale));
	const height = Math.max(1, Math.round(box.h * scale));
	const canvas =
		typeof OffscreenCanvas !== "undefined"
			? new OffscreenCanvas(width, height)
			: Object.assign(makeElement(currentDocument(), "canvas"), { width, height });
	const ctx: Ctx2D | null = canvas.getContext("2d");
	if (!ctx) throw new Error("exportPng: 2d context unavailable");

	if (layout.paintBackground) {
		ctx.fillStyle = layout.backgroundColor;
		ctx.fillRect(0, 0, width, height);
	}
	const base = [scale, 0, 0, scale, -box.x * scale, -box.y * scale] as const;
	paintSceneElements(ctx, scene, layout.elements, (el) => layout.drawables.get(el.id)!, base, {
		background: layout.backgroundColor,
		images,
		color: layout.color,
	});
	images.dispose();

	if (canvas instanceof OffscreenCanvas) return canvas.convertToBlob({ type: "image/png" });
	const { promise, resolve, reject } = Promise.withResolvers<Blob>();
	canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("exportPng: canvas.toBlob failed"))), "image/png");
	return promise;
}
