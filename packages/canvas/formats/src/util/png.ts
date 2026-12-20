/**
 * PNG container helpers: chunk reading/writing with CRC-32, and the three text chunk kinds (tEXt, zTXt, iTXt).
 * Only metadata chunks are interpreted; image data (IDAT) is passed through untouched.
 */
import { bytesToBinary, concatBytes, utf8Decode } from "./bytes";
import { rawDecompress, zlibDecompress } from "./zlib";

export const PNG_SIGNATURE: Uint8Array = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

export interface PngChunk {
	/** Four ASCII letters, e.g. `IHDR`, `tEXt`. */
	type: string;
	data: Uint8Array;
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

/** CRC-32 (ISO 3309, as PNG uses) over the concatenation of `parts`. */
export function crc32(...parts: Uint8Array[]): number {
	let c = 0xffffffff;
	for (const bytes of parts) {
		for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

export function isPng(bytes: Uint8Array): boolean {
	if (bytes.length < 8) return false;
	for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIGNATURE[i]) return false;
	return true;
}

/** Split a PNG into chunks. CRCs are not verified so slightly damaged files still yield their metadata. Throws if the signature is wrong. */
export function readPngChunks(png: Uint8Array): PngChunk[] {
	if (!isPng(png)) throw new Error("Not a PNG file");
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
	const chunks: PngChunk[] = [];
	let pos = 8;
	while (pos + 8 <= png.length) {
		const length = view.getUint32(pos);
		const type = String.fromCharCode(png[pos + 4]!, png[pos + 5]!, png[pos + 6]!, png[pos + 7]!);
		const end = pos + 8 + length;
		if (end + 4 > png.length) break;
		chunks.push({ type, data: png.subarray(pos + 8, end) });
		pos = end + 4;
		if (type === "IEND") break;
	}
	return chunks;
}

export function writePngChunks(chunks: readonly PngChunk[]): Uint8Array {
	const parts: Uint8Array[] = [PNG_SIGNATURE];
	for (const chunk of chunks) {
		const header = new Uint8Array(8);
		new DataView(header.buffer).setUint32(0, chunk.data.length);
		for (let i = 0; i < 4; i++) header[4 + i] = chunk.type.charCodeAt(i);
		const crc = new Uint8Array(4);
		new DataView(crc.buffer).setUint32(0, crc32(header.subarray(4), chunk.data));
		parts.push(header, chunk.data, crc);
	}
	return concatBytes(parts);
}

/** Latin-1 string to bytes; throws on characters above U+00FF because tEXt cannot store them. */
function latin1(text: string): Uint8Array {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code > 0xff) throw new Error("tEXt chunks only store Latin-1; encode the payload first");
		out[i] = code;
	}
	return out;
}

/** Build a tEXt chunk. `text` must be a Latin-1 string (every char code <= 0xFF). */
export function makeTextChunk(keyword: string, text: string): PngChunk {
	if (keyword.length < 1 || keyword.length > 79) throw new Error("PNG text keyword must be 1-79 characters");
	return { type: "tEXt", data: concatBytes([latin1(keyword), Uint8Array.of(0), latin1(text)]) };
}

export interface PngText {
	keyword: string;
	text: string;
}

function inflateAny(data: Uint8Array): Uint8Array {
	try {
		return zlibDecompress(data);
	} catch {
		// draw.io CLI before jgraph/drawio-desktop#2425 wrote a bare DEFLATE stream into zTXt.
		return rawDecompress(data);
	}
}

/** Decode tEXt, zTXt or iTXt. tEXt/zTXt text is returned as a Latin-1 string, iTXt as proper UTF-16. Returns null for other chunk types or malformed chunks. */
export function readTextChunk(chunk: PngChunk): PngText | null {
	const d = chunk.data;
	if (chunk.type !== "tEXt" && chunk.type !== "zTXt" && chunk.type !== "iTXt") return null;
	const zero = d.indexOf(0);
	if (zero < 1) return null;
	const keyword = bytesToBinary(d.subarray(0, zero));
	try {
		if (chunk.type === "tEXt") return { keyword, text: bytesToBinary(d.subarray(zero + 1)) };
		if (chunk.type === "zTXt") return { keyword, text: bytesToBinary(inflateAny(d.subarray(zero + 2))) };
		const compressed = d[zero + 1] === 1;
		const langEnd = d.indexOf(0, zero + 3);
		if (langEnd < 0) return null;
		const translatedEnd = d.indexOf(0, langEnd + 1);
		if (translatedEnd < 0) return null;
		const body = d.subarray(translatedEnd + 1);
		return { keyword, text: utf8Decode(compressed ? inflateAny(body) : body) };
	} catch {
		return null;
	}
}

export function readPngTexts(png: Uint8Array): PngText[] {
	const out: PngText[] = [];
	for (const chunk of readPngChunks(png)) {
		const text = readTextChunk(chunk);
		if (text) out.push(text);
	}
	return out;
}

/**
 * Insert text chunks directly after IHDR, in the given order, replacing existing text chunks that use the
 * same keywords. Placing them first matters: Excalidraw reads only the first tEXt chunk of a file and
 * draw.io stops scanning at the first IDAT.
 */
export function insertTextChunks(png: Uint8Array, additions: readonly PngChunk[]): Uint8Array {
	const chunks = readPngChunks(png);
	const keywords = new Set(additions.map((c) => readTextChunk(c)?.keyword));
	const kept = chunks.filter((c) => {
		const t = readTextChunk(c);
		return !(t && keywords.has(t.keyword));
	});
	const ihdr = kept.findIndex((c) => c.type === "IHDR");
	if (ihdr < 0) throw new Error("PNG has no IHDR chunk");
	kept.splice(ihdr + 1, 0, ...additions);
	return writePngChunks(kept);
}
