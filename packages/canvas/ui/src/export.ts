import { currentDocument, makeElement } from "@opal/dom";
import { writePdf } from "@opal/canvas-formats/pdf";
import { invalidXmlChars, parseCanvas } from "./file";
import { usedAssetIds, type Scene } from "@opal/canvas-model";
import {
	ImageStore,
	isHandFontLoaded,
	layoutExport,
	loadHandFont,
	paintSceneElements,
	sceneUsesHandFont,
	svgFromLayout,
	type CanvasTheme,
	type Ctx2D,
	type ExportLayout,
	type Matrix,
} from "@opal/canvas-render";

// Keep the backing store under 64 MiB even for very wide or tall scenes.
const MAX_EDGE = 8192;
const MAX_PIXELS = 16_000_000;
const MAX_DECODED_PIXELS = 32 * 1024 * 1024;

async function paintRaster(ctx: Ctx2D, scene: Scene, layout: ExportLayout, transform: Matrix): Promise<void> {
	const { elements, drawables, backgroundColor } = layout;
	let start = 0;
	let pixels = 0;
	let frameScene: Scene | undefined;
	const ids = new Set<string>();
	let assets = Object.create(null) as Scene["assets"];

	// Decode in z-order batches: ImageStore's normal eviction would otherwise drop
	// some of the first images before painting a board with many large assets.
	const paintBatch = async (end: number) => {
		const store = ids.size
			? new ImageStore(undefined, { initialPx: 4096, budgetBytes: MAX_DECODED_PIXELS * 4 })
			: undefined;
		try {
			if (store) {
				store.sync(assets, ids);
				await store.ready();
			}
			const images = new Map(store?.bitmaps());
			if (images.size !== ids.size) throw new Error("Could not decode all images for export.");
			const batch = start === 0 && end === elements.length ? elements : elements.slice(start, end);
			// Only frames are needed to resolve clipping, including frames outside the batch.
			const clipping =
				batch === elements
					? scene
					: (frameScene ??= { ...scene, elements: elements.filter((el) => el.type === "frame") });
			paintSceneElements(ctx, clipping, batch, (el) => drawables.get(el.id)!, transform, {
				background: backgroundColor,
				images,
			});
		} finally {
			store?.dispose();
		}
	};

	for (const [index, el] of elements.entries()) {
		if (el.type !== "image" || ids.has(el.assetId)) continue;
		const asset = scene.assets[el.assetId]!;
		// Match ImageStore's SVG sizing; the portable codec verifies raster headers.
		let cost = asset.width * asset.height;
		if (asset.mime === "image/svg+xml") {
			const svgScale = Math.min(4, 1024 / Math.max(asset.width, asset.height));
			cost = Math.max(1, Math.ceil(asset.width * svgScale)) * Math.max(1, Math.ceil(asset.height * svgScale));
		}
		if (pixels + cost > MAX_DECODED_PIXELS) {
			await paintBatch(index);
			start = index;
			pixels = 0;
			ids.clear();
			assets = Object.create(null) as Scene["assets"];
		}
		ids.add(el.assetId);
		assets[el.assetId] = asset;
		pixels += cost;
	}
	await paintBatch(elements.length);
}

async function rasterize(scene: Scene, layout: ExportLayout): Promise<Blob> {
	const { box, backgroundColor } = layout;
	const scale = Math.min(2, MAX_EDGE / Math.max(box.w, box.h), Math.sqrt(MAX_PIXELS / box.w) / Math.sqrt(box.h));
	const width = Math.max(1, Math.floor(box.w * scale));
	const height = Math.max(1, Math.floor(box.h * scale));
	const sx = width / box.w;
	const sy = height / box.h;
	const canvas = makeElement(currentDocument(), "canvas");
	canvas.width = width;
	canvas.height = height;
	try {
		// An opaque background can be encoded directly as RGB, avoiding PNG alpha
		// channel extraction when the image is embedded in a PDF.
		const ctx = canvas.getContext("2d", { alpha: !/^#[\da-f]{6}$/i.test(backgroundColor) });
		if (!ctx) throw new Error("Could not create an image for this canvas.");

		ctx.fillStyle = backgroundColor;
		ctx.fillRect(0, 0, width, height);
		await paintRaster(ctx, scene, layout, [sx, 0, 0, sy, -box.x * sx, -box.y * sy]);
		const { promise, resolve, reject } = Promise.withResolvers<Blob>();
		canvas.toBlob((blob) => {
			if (blob?.size && blob.type === "image/png") resolve(blob);
			else reject(new Error("Could not encode the canvas as PNG."));
		}, "image/png");
		return await promise;
	} finally {
		canvas.width = 0;
	}
}

function svgBlob(scene: Scene, layout: ExportLayout): Blob {
	const svg = svgFromLayout(scene, layout, { embedFonts: isHandFontLoaded() });
	// Preserve every valid Unicode character while keeping pasted XML 1.0-invalid
	// controls from making the entire exported document unreadable.
	return new Blob([svg.replace(invalidXmlChars, "\uFFFD")], { type: "image/svg+xml" });
}

/** SVG picture of an Opal canvas file for showing inside a note; undefined for an empty board. */
export async function canvasPicture(source: string, theme: CanvasTheme): Promise<Blob | undefined> {
	const scene = parseCanvas(source);
	if (!scene.elements.length) return undefined;
	if (sceneUsesHandFont(scene)) await loadHandFont();
	return svgBlob(scene, layoutExport(scene, { theme }));
}

export async function exportCanvas(scene: Scene, format: "svg" | "png" | "pdf"): Promise<Blob> {
	if (!scene.elements.length) throw new Error("Cannot export an empty canvas.");
	const used = usedAssetIds(scene.elements);
	for (const id of used) {
		const asset = scene.assets[id];
		if (!asset?.data || (asset.mime !== "image/svg+xml" && !asset.data.startsWith(`data:${asset.mime};base64,`))) {
			throw new Error("Cannot export a canvas with missing or external images.");
		}
	}
	if (sceneUsesHandFont(scene)) await loadHandFont();
	const layout = layoutExport(scene, {});
	const { x, y, w, h } = layout.box;
	if (![x, y, w, h, x + w, y + h].every(Number.isFinite) || w <= 0 || h <= 0) {
		throw new Error("Invalid canvas bounds.");
	}
	if (format === "svg") return svgBlob(scene, layout);

	const png = await rasterize(scene, layout);
	if (format === "png") return png;

	// CSS pixels to PDF points, with the PDF 1.5 page limit of 200 inches per side.
	const points = Math.min(72 / 96, 14_400 / Math.max(w, h));
	const image = new Uint8Array(await png.arrayBuffer());
	const pdf = writePdf([{ image, width: Math.max(1, w * points), height: Math.max(1, h * points) }]);
	return new Blob([pdf as Uint8Array<ArrayBuffer>], { type: "application/pdf" });
}
