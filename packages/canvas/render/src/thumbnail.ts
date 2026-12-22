import { currentDocument, makeElement } from "@opal/dom";
import type { Scene } from "@opal/canvas-model";
import { layoutExport, type ExportLayout } from "./exportCommon";
import type { Ctx2D } from "./paint";
import { paintSceneElements } from "./paintScene";
import { bytesToBase64, svgFromLayout, svgOfRaster, type SvgExportOptions } from "./svg";

/** Longest side, in pixels, of the first raster tried. */
const RASTER_SIDE = 640;
/** Below this longest side a raster is no longer a useful thumbnail. */
const MIN_RASTER_SIDE = 160;
/** Each retry draws the raster at this fraction of the previous side. */
const SHRINK = 0.7;
/** Room the SVG wrapper needs around the base64 payload. */
const WRAPPER_BYTES = 400;

/** Length the SVG export of `layout` is going to have, within a few percent, computed without building any string. */
function estimateSvgLength(layout: ExportLayout): number {
	let n = 0;
	for (const el of layout.elements) {
		n += 70;
		for (const op of layout.drawables.get(el.id)!.ops) {
			if (op.kind === "path") n += op.d.length + 100;
			else if (op.kind === "text") for (const line of op.lines) n += 170 + line.length;
			else n += 110;
		}
	}
	return n;
}

function createCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
	return typeof OffscreenCanvas !== "undefined"
		? new OffscreenCanvas(width, height)
		: Object.assign(makeElement(currentDocument(), "canvas"), { width, height });
}

/** webp where the browser encodes it (it hands back a PNG otherwise, and says so in `blob.type`). */
function encode(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
	if (canvas instanceof OffscreenCanvas) return canvas.convertToBlob({ type: "image/webp", quality: 0.8 });
	const { promise, resolve, reject } = Promise.withResolvers<Blob>();
	canvas.toBlob(
		(b) => (b ? resolve(b) : reject(new Error("exportThumbnail: canvas.toBlob failed"))),
		"image/webp",
		0.8,
	);
	return promise;
}

/** The scene drawn like `exportPng` (same background, padding and picture placeholders) at thumbnail size, wrapped as an SVG that fits `maxBytes`. */
async function rasterSvg(scene: Scene, layout: ExportLayout, maxBytes: number): Promise<string> {
	const { box } = layout;
	let scale = Math.min(1, RASTER_SIDE / Math.max(box.w, box.h));
	for (;;) {
		const width = Math.max(1, Math.round(box.w * scale));
		const height = Math.max(1, Math.round(box.h * scale));
		const canvas = createCanvas(width, height);
		const ctx: Ctx2D | null = canvas.getContext("2d");
		if (!ctx) throw new Error("exportThumbnail: 2d context unavailable");
		if (layout.paintBackground) {
			ctx.fillStyle = layout.backgroundColor;
			ctx.fillRect(0, 0, width, height);
		}
		const base = [scale, 0, 0, scale, -box.x * scale, -box.y * scale] as const;
		paintSceneElements(ctx, scene, layout.elements, (el) => layout.drawables.get(el.id)!, base, {
			background: layout.backgroundColor,
			images: { get: () => undefined },
			color: layout.color,
		});
		const blob = await encode(canvas);
		if (Math.ceil(blob.size / 3) * 4 + WRAPPER_BYTES <= maxBytes) {
			const svg = svgOfRaster(
				box,
				`data:${blob.type};base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`,
			);
			if (svg.length <= maxBytes) return svg;
		}
		if (Math.max(width, height) * SHRINK < MIN_RASTER_SIDE)
			throw new Error("exportThumbnail: the raster does not fit the size limit");
		scale *= SHRINK;
	}
}

/**
 * The scene as an SVG of at most `maxBytes` characters: the vector export when it fits, otherwise a thumbnail-sized
 * raster wrapped in an SVG with the same box. The vector export is not even built when its size is already clear.
 */
export async function exportThumbnail(scene: Scene, opts: SvgExportOptions, maxBytes: number): Promise<string> {
	const layout = layoutExport(scene, opts);
	if (estimateSvgLength(layout) <= maxBytes) {
		const svg = svgFromLayout(scene, layout, opts);
		if (svg.length <= maxBytes) return svg;
	}
	return rasterSvg(scene, layout, maxBytes);
}
