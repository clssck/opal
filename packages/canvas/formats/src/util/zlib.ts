/**
 * Synchronous deflate/inflate through fflate (MIT, ~8 KB minified, no dependencies). Every embed API in this
 * package is synchronous, so the async CompressionStream API cannot be used.
 */
import { deflateSync, inflateSync, unzlibSync, zlibSync } from "fflate";

/** zlib (RFC 1950) stream, what pako.deflate writes and Excalidraw stores. */
export function zlibCompress(data: Uint8Array): Uint8Array {
	return zlibSync(data);
}

export function zlibDecompress(data: Uint8Array): Uint8Array {
	return unzlibSync(data);
}

/** Raw deflate (RFC 1951), what pako.deflateRaw writes and draw.io stores in compressed diagrams. */
export function rawCompress(data: Uint8Array): Uint8Array {
	return deflateSync(data);
}

export function rawDecompress(data: Uint8Array): Uint8Array {
	return inflateSync(data);
}
