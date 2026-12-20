/** Data-URL and image-header helpers for moving `Asset`s in and out of other formats. */
import type { Asset, InlineAsset } from "@opal/canvas-model";
import { ASSET_MIMES } from "../common/scene";
import { base64Decode, base64Encode, utf8Decode, utf8ToBase64 } from "./bytes";

export interface ParsedDataUrl {
	mime: string;
	bytes: Uint8Array;
}

/** Decode `data:<mime>[;base64],<payload>`. Also accepts the draw.io style form without `;base64` where the payload is base64 anyway. */
export function parseDataUrl(url: string, assumeBase64 = false): ParsedDataUrl | null {
	const match = /^data:([^;,]*)((?:;[^,]*)?),(.*)$/s.exec(url);
	if (!match) return null;
	const mime = (match[1] || "text/plain").toLowerCase();
	const isBase64 = /;base64/i.test(match[2] ?? "") || assumeBase64;
	const payload = match[3] ?? "";
	try {
		if (isBase64) return { mime, bytes: base64Decode(decodeURIComponent(payload)) };
		return { mime, bytes: new TextEncoder().encode(decodeURIComponent(payload)) };
	} catch {
		return null;
	}
}

function readLength(value: string | undefined): number | undefined {
	if (!value) return undefined;
	const match = /^\s*([0-9]*\.?[0-9]+)\s*(px)?\s*$/.exec(value);
	return match ? Number.parseFloat(match[1]!) : undefined;
}

export function svgSize(svg: string): { width: number; height: number } | null {
	const tag = /<svg\b[^>]*>/i.exec(svg)?.[0];
	if (!tag) return null;
	const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
	let width = readLength(attr("width"));
	let height = readLength(attr("height"));
	const viewBox = attr("viewBox")
		?.trim()
		.split(/[\s,]+/)
		.map(Number);
	if (viewBox && viewBox.length === 4 && viewBox.every(Number.isFinite)) {
		width ??= viewBox[2]!;
		height ??= viewBox[3]!;
	}
	return width && height ? { width, height } : null;
}

/** Pixel size from the file header; null when the format is not recognised or truncated. */
export function rasterSize(bytes: Uint8Array): { width: number; height: number } | null {
	const b = bytes;
	if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50) {
		const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
		return { width: v.getUint32(16), height: v.getUint32(20) };
	}
	if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
		return { width: b[6]! | (b[7]! << 8), height: b[8]! | (b[9]! << 8) };
	}
	if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
		let pos = 2;
		while (pos + 9 < b.length) {
			if (b[pos] !== 0xff) {
				pos++;
				continue;
			}
			const marker = b[pos + 1]!;
			if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
				return { width: (b[pos + 7]! << 8) | b[pos + 8]!, height: (b[pos + 5]! << 8) | b[pos + 6]! };
			}
			pos += 2 + ((b[pos + 2]! << 8) | b[pos + 3]!);
		}
		return null;
	}
	if (b.length >= 30 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) {
		const kind = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
		if (kind === "VP8 ") return { width: (b[26]! | (b[27]! << 8)) & 0x3fff, height: (b[28]! | (b[29]! << 8)) & 0x3fff };
		if (kind === "VP8L") {
			const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
			return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
		}
		if (kind === "VP8X") {
			return {
				width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)),
				height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)),
			};
		}
	}
	return null;
}

/** The inline bytes of an asset. Exporters need them, so an asset that lives only on the server must go through `inlineAssets` first. */
export function inlineData(asset: Asset): string {
	if (asset.data === undefined)
		throw new Error(`Image ${asset.id} is stored on the server; call inlineAssets(scene) before exporting.`);
	return asset.data;
}

export function assetDataUrl(asset: Asset): string {
	const data = inlineData(asset);
	return asset.mime === "image/svg+xml" ? `data:image/svg+xml;base64,${utf8ToBase64(data)}` : data;
}

/**
 * Build an `Asset` from raw image bytes. `fallback` supplies the size when the header cannot be read
 * (for example the Excalidraw element's own box).
 */
export function assetFromBytes(
	id: string,
	mime: string,
	bytes: Uint8Array,
	fallback: { width: number; height: number },
): InlineAsset | null {
	const normalizedMime = mime === "image/jpg" ? "image/jpeg" : mime;
	if (!ASSET_MIMES.includes(normalizedMime)) return null;
	if (normalizedMime === "image/svg+xml") {
		const svg = utf8Decode(bytes);
		return { id, mime: "image/svg+xml", data: svg, ...(svgSize(svg) ?? fallback) };
	}
	return {
		id,
		mime: normalizedMime as Asset["mime"],
		data: `data:${normalizedMime};base64,${base64Encode(bytes)}`,
		...(rasterSize(bytes) ?? fallback),
	};
}

export function assetFromDataUrl(
	id: string,
	url: string,
	fallback: { width: number; height: number },
	assumeBase64 = false,
): InlineAsset | null {
	const parsed = parseDataUrl(url, assumeBase64);
	return parsed ? assetFromBytes(id, parsed.mime, parsed.bytes, fallback) : null;
}
