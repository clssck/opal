import { currentDocument, makeElement } from "@opal/dom";
import type { Asset } from "@opal/canvas-model";

/** Longest side of an uploaded raster image ("4K"); larger pictures are scaled down to it. */
export const MAX_UPLOAD_SIDE = 4096;
/** PNGs at least this big are tried as WebP: big PNGs are almost always photos, where WebP is several times smaller. */
const REENCODE_MIN_BYTES = 1_500_000;
/** A re-encode is kept only when it saves at least this share of the original size. */
const REENCODE_KEEP_RATIO = 0.7;
const LOSSY_QUALITY = 0.92;

export type RasterMime = Exclude<Asset["mime"], "image/svg+xml">;

export interface PreparedRaster {
	blob: Blob;
	mime: RasterMime;
	/** Pixel size of `blob`. */
	width: number;
	height: number;
	/** SHA-256 (hex) of `blob`; absent where `crypto.subtle` is unavailable (insecure origins). */
	hash?: string;
}

type Surface = OffscreenCanvas | HTMLCanvasElement;

function surface(w: number, h: number): Surface {
	return typeof OffscreenCanvas !== "undefined"
		? new OffscreenCanvas(w, h)
		: Object.assign(makeElement(currentDocument(), "canvas"), { width: w, height: h });
}

function encode(canvas: Surface, type: string, quality?: number): Promise<Blob> {
	if (canvas instanceof OffscreenCanvas) return canvas.convertToBlob({ type, quality });
	const { promise, resolve, reject } = Promise.withResolvers<Blob>();
	canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the image"))), type, quality);
	return promise;
}

/** Alpha from which a pixel counts as opaque: edge antialiasing of an opaque picture can leave 249s that JPEG may flatten. */
const OPAQUE_ALPHA = 240;

/** True when a visibly transparent pixel exists (so JPEG, which has no alpha, would change the picture). */
function hasAlpha(canvas: Surface): boolean {
	const ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = canvas.getContext("2d");
	if (!ctx) return true;
	const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
	for (let i = 3; i < data.length; i += 4) if (data[i]! < OPAQUE_ALPHA) return true;
	return false;
}

async function sha256Hex(blob: Blob): Promise<string | undefined> {
	if (typeof crypto === "undefined" || !crypto.subtle) return undefined;
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
	return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Get a raster image ready to store: scaled down to `MAX_UPLOAD_SIDE` on its long side, and big PNG photos
 * re-encoded as WebP (or JPEG where WebP cannot be written and the picture has no transparency) when that is
 * clearly smaller. Anything else keeps its original bytes untouched. GIFs are never re-encoded, so a GIF above
 * the size limit is refused rather than flattened.
 */
export async function prepareRaster(file: Blob, mime: RasterMime): Promise<PreparedRaster> {
	const bitmap = await createImageBitmap(file);
	try {
		const side = Math.max(bitmap.width, bitmap.height);
		const scale = Math.min(1, MAX_UPLOAD_SIDE / side);
		const resize = scale < 1;
		if (mime === "image/gif" && resize)
			throw new Error(`GIF images can be at most ${MAX_UPLOAD_SIDE} pixels wide or tall.`);
		const reencode = mime === "image/png" && file.size >= REENCODE_MIN_BYTES;
		if (!resize && !reencode)
			return { blob: file, mime, width: bitmap.width, height: bitmap.height, hash: await sha256Hex(file) };

		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const canvas = surface(width, height);
		const ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = canvas.getContext("2d");
		if (!ctx) throw new Error("2d canvas is unavailable");
		ctx.imageSmoothingQuality = "high";
		ctx.drawImage(bitmap, 0, 0, width, height);

		// Candidates; the smallest that is a type we store wins.
		const candidates: Blob[] = [];
		if (mime === "image/jpeg") candidates.push(await encode(canvas, "image/jpeg", LOSSY_QUALITY));
		else {
			const webp = await encode(canvas, "image/webp", LOSSY_QUALITY);
			candidates.push(webp);
			// Browsers that cannot write WebP answer with a PNG; fall back to JPEG when no pixel is transparent.
			if (webp.type !== "image/webp" && !hasAlpha(canvas))
				candidates.push(await encode(canvas, "image/jpeg", LOSSY_QUALITY));
			if (resize) candidates.push(await encode(canvas, "image/png"));
		}
		const pick = candidates
			.filter((b) => b.type === "image/webp" || b.type === "image/jpeg" || b.type === "image/png")
			.reduce<Blob | null>((a, b) => (a && a.size <= b.size ? a : b), null);
		if (!pick || (!resize && pick.size > file.size * REENCODE_KEEP_RATIO)) {
			if (resize) throw new Error("The image could not be scaled down.");
			return { blob: file, mime, width: bitmap.width, height: bitmap.height, hash: await sha256Hex(file) };
		}
		return { blob: pick, mime: pick.type as RasterMime, width, height, hash: await sha256Hex(pick) };
	} finally {
		bitmap.close();
	}
}
