import type { Asset } from "@opal/canvas-model";

/** Longest side of an uploaded raster image ("4K"); larger pictures are scaled down to it. */
export const MAX_UPLOAD_SIDE = 4096;
/** Bound source pixels before a browser decoder can allocate them. Matches the export decode budget. */
const MAX_SOURCE_PIXELS = 32 * 1024 * 1024;
/** Keep pathological single rows/columns bounded even when their total pixel count is small. */
const MAX_SOURCE_SIDE = 16_384;
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;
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
		: Object.assign(document.createElement("canvas"), { width: w, height: h });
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
	const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
	if (!ctx) return true;
	const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
	for (let i = 3; i < data.length; i += 4) if (data[i]! < OPAQUE_ALPHA) return true;
	return false;
}

async function sha256Hex(blob: Blob): Promise<string | undefined> {
	if (!globalThis.crypto?.subtle) return undefined;
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
	return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

interface RasterSize {
	width: number;
	height: number;
}

function ascii(bytes: Uint8Array, at: number, value: string): boolean {
	if (at + value.length > bytes.length) return false;
	for (let i = 0; i < value.length; i++) if (bytes[at + i] !== value.charCodeAt(i)) return false;
	return true;
}

function be16(bytes: Uint8Array, at: number): number {
	return bytes[at]! * 256 + bytes[at + 1]!;
}

function be32(bytes: Uint8Array, at: number): number {
	return be16(bytes, at) * 65_536 + be16(bytes, at + 2);
}

function le16(bytes: Uint8Array, at: number): number {
	return bytes[at]! + bytes[at + 1]! * 256;
}

function le24(bytes: Uint8Array, at: number): number {
	return le16(bytes, at) + bytes[at + 2]! * 65_536;
}

function le32(bytes: Uint8Array, at: number): number {
	return le24(bytes, at) + bytes[at + 3]! * 16_777_216;
}

function pngSize(bytes: Uint8Array): RasterSize | null {
	if (
		bytes.length < 24 ||
		!ascii(bytes, 0, "\x89PNG\r\n\x1a\n") ||
		be32(bytes, 8) !== 13 ||
		!ascii(bytes, 12, "IHDR")
	)
		return null;
	return { width: be32(bytes, 16), height: be32(bytes, 20) };
}

function skipGifBlocks(bytes: Uint8Array, start: number): number {
	let at = start;
	while (at < bytes.length) {
		const length = bytes[at++]!;
		if (length === 0) return at;
		if (at + length > bytes.length) return -1;
		at += length;
	}
	return -1;
}

function gifSize(bytes: Uint8Array): RasterSize | null {
	if (bytes.length < 13 || (!ascii(bytes, 0, "GIF87a") && !ascii(bytes, 0, "GIF89a"))) return null;
	const width = le16(bytes, 6);
	const height = le16(bytes, 8);
	let at = 13 + (bytes[10]! & 0x80 ? 3 * (2 << (bytes[10]! & 7)) : 0);
	let hasImage = false;
	while (at < bytes.length) {
		const block = bytes[at++]!;
		if (block === 0x3b) return hasImage ? { width, height } : null;
		if (block === 0x21) {
			if (at >= bytes.length) return null;
			at = skipGifBlocks(bytes, at + 1); // Extension label, then data sub-blocks.
		} else if (block === 0x2c) {
			if (at + 9 > bytes.length) return null;
			const left = le16(bytes, at);
			const top = le16(bytes, at + 2);
			const frameWidth = le16(bytes, at + 4);
			const frameHeight = le16(bytes, at + 6);
			const packed = bytes[at + 8]!;
			if (
				frameWidth === 0 ||
				frameHeight === 0 ||
				left + frameWidth > width ||
				top + frameHeight > height
			)
				return null;
			hasImage = true;
			at += 9 + (packed & 0x80 ? 3 * (2 << (packed & 7)) : 0);
			if (at >= bytes.length) return null;
			at = skipGifBlocks(bytes, at + 1); // LZW code size, then image data sub-blocks.
		} else {
			return null;
		}
		if (at < 0) return null;
	}
	return null;
}

function webpBitstreamSize(bytes: Uint8Array, kindAt: number, payloadAt: number, length: number): RasterSize | null {
	if (ascii(bytes, kindAt, "VP8 ") && length >= 10 && ascii(bytes, payloadAt + 3, "\x9d\x01\x2a"))
		return { width: le16(bytes, payloadAt + 6) & 0x3fff, height: le16(bytes, payloadAt + 8) & 0x3fff };
	if (ascii(bytes, kindAt, "VP8L") && length >= 5 && bytes[payloadAt] === 0x2f) {
		const bits = le32(bytes, payloadAt + 1);
		return { width: (bits & 0x3fff) + 1, height: (Math.floor(bits / 16_384) & 0x3fff) + 1 };
	}
	return null;
}

function webpSize(bytes: Uint8Array): RasterSize | null {
	if (bytes.length < 20 || !ascii(bytes, 0, "RIFF") || !ascii(bytes, 8, "WEBP")) return null;
	const end = le32(bytes, 4) + 8;
	if (end < 20 || end > bytes.length) return null;
	let canvas: RasterSize | null = null;
	let still: RasterSize | null = null;
	let hasImage = false;
	let at = 12;
	while (at < end) {
		if (at + 8 > end) return null;
		const length = le32(bytes, at + 4);
		const payload = at + 8;
		const next = payload + length + (length & 1);
		if (next > end) return null;
		if (ascii(bytes, at, "VP8X")) {
			if (at !== 12 || length !== 10 || canvas) return null;
			canvas = { width: le24(bytes, payload + 4) + 1, height: le24(bytes, payload + 7) + 1 };
		} else {
			const size = webpBitstreamSize(bytes, at, payload, length);
			if (size) {
				if (still || (canvas && (size.width !== canvas.width || size.height !== canvas.height))) return null;
				still = size;
				hasImage = true;
			} else if (ascii(bytes, at, "ANMF")) {
				if (!canvas || length < 16) return null;
				const left = le24(bytes, payload) * 2;
				const top = le24(bytes, payload + 3) * 2;
				const frameWidth = le24(bytes, payload + 6) + 1;
				const frameHeight = le24(bytes, payload + 9) + 1;
				if (left + frameWidth > canvas.width || top + frameHeight > canvas.height) return null;
				let frameImage = false;
				for (let part = payload + 16; part < payload + length; ) {
					if (part + 8 > payload + length) return null;
					const partLength = le32(bytes, part + 4);
					const partPayload = part + 8;
					const partNext = partPayload + partLength + (partLength & 1);
					if (partNext > payload + length) return null;
					const frameSize = webpBitstreamSize(bytes, part, partPayload, partLength);
					if (frameSize) {
						if (frameImage || frameSize.width !== frameWidth || frameSize.height !== frameHeight) return null;
						frameImage = true;
					}
					part = partNext;
				}
				if (!frameImage) return null;
				hasImage = true;
			}
		}
		at = next;
	}
	return at === end && hasImage ? (canvas ?? still) : null;
}

function jpegSize(bytes: Uint8Array): RasterSize | null {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	let size: RasterSize | null = null;
	let at = 2;
	while (at < bytes.length) {
		if (bytes[at++] !== 0xff) return null;
		while (bytes[at] === 0xff) at++;
		const marker = bytes[at++];
		if (marker === undefined) return null;
		if (marker === 0xd9) return size;
		if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		if (at + 2 > bytes.length) return null;
		const length = be16(bytes, at);
		if (length < 2 || at + length > bytes.length) return null;
		const isStartOfFrame =
			marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (isStartOfFrame) {
			if (length < 8) return null;
			const frame = { width: be16(bytes, at + 5), height: be16(bytes, at + 3) };
			if (size && (size.width !== frame.width || size.height !== frame.height)) return null;
			size = frame;
		}
		if (marker === 0xda) return size;
		at += length;
	}
	return null;
}

function rasterSize(bytes: Uint8Array, mime: RasterMime): RasterSize | null {
	switch (mime) {
		case "image/png":
			return pngSize(bytes);
		case "image/jpeg":
			return jpegSize(bytes);
		case "image/webp":
			return webpSize(bytes);
		case "image/gif":
			return gifSize(bytes);
	}
}

let rasterImportQueue = Promise.resolve();

/** Serialize bounded decoder work so separate drop/paste events cannot multiply its peak memory. */
async function withRasterImportSlot<T>(task: () => Promise<T>): Promise<T> {
	const previous = rasterImportQueue;
	const { promise, resolve } = Promise.withResolvers<void>();
	rasterImportQueue = promise;
	await previous;
	try {
		return await task();
	} finally {
		resolve();
	}
}

/**
 * Get a raster image ready to store: reject unsafe source dimensions before decoding, scale down to
 * `MAX_UPLOAD_SIDE` on its long side, and re-encode big PNG photos as WebP (or JPEG where WebP cannot be written
 * and the picture has no transparency) when that is clearly smaller. Anything else keeps its original bytes
 * untouched. GIFs are never re-encoded, so a GIF above the size limit is refused rather than flattened.
 */
async function prepareRasterInSlot(file: Blob, mime: RasterMime): Promise<PreparedRaster> {
	if (file.size > MAX_UPLOAD_BYTES) throw new Error("Image is too large.");
	const source = rasterSize(new Uint8Array(await file.arrayBuffer()), mime);
	if (!source || source.width <= 0 || source.height <= 0) throw new Error("Invalid or unsupported image data.");
	if (
		source.width > MAX_SOURCE_SIDE ||
		source.height > MAX_SOURCE_SIDE ||
		source.width * source.height > MAX_SOURCE_PIXELS
	)
		throw new Error("Image dimensions are too large.");
	const sourceSide = Math.max(source.width, source.height);
	const sourceScale = Math.min(1, MAX_UPLOAD_SIDE / sourceSide);
	const sourceResize = sourceScale < 1;
	if (mime === "image/gif" && sourceResize)
		throw new Error(`GIF images can be at most ${MAX_UPLOAD_SIDE} pixels wide or tall.`);
	const decodeOptions: ImageBitmapOptions | undefined = sourceResize
		? {
				resizeWidth: Math.max(1, Math.round(source.width * sourceScale)),
				resizeHeight: Math.max(1, Math.round(source.height * sourceScale)),
				resizeQuality: "high",
			}
		: undefined;
	const bitmap = decodeOptions ? await createImageBitmap(file, decodeOptions) : await createImageBitmap(file);
	try {
		if (
			bitmap.width <= 0 ||
			bitmap.height <= 0 ||
			bitmap.width > MAX_SOURCE_SIDE ||
			bitmap.height > MAX_SOURCE_SIDE ||
			bitmap.width * bitmap.height > MAX_SOURCE_PIXELS
		)
			throw new Error("Decoded image dimensions are too large.");
		const decodedSide = Math.max(bitmap.width, bitmap.height);
		const scale = Math.min(1, MAX_UPLOAD_SIDE / decodedSide);
		const resize = sourceResize || scale < 1;
		if (mime === "image/gif" && resize)
			throw new Error(`GIF images can be at most ${MAX_UPLOAD_SIDE} pixels wide or tall.`);
		const reencode = mime === "image/png" && file.size >= REENCODE_MIN_BYTES;
		if (!resize && !reencode)
			return { blob: file, mime, width: bitmap.width, height: bitmap.height, hash: await sha256Hex(file) };

		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const canvas = surface(width, height);
		const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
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

export function prepareRaster(file: Blob, mime: RasterMime): Promise<PreparedRaster> {
	return withRasterImportSlot(() => prepareRasterInSlot(file, mime));
}
