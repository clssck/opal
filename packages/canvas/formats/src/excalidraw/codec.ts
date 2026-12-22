/**
 * Excalidraw's embedded-payload envelope, shared by the SVG comment payload and the PNG tEXt chunk.
 * Source: packages/excalidraw/data/encode.ts `encode`/`decode` (lines 99-144): the JSON text is zlib-deflated
 * (pako.deflate), turned into a "byte string" (one char per byte) and wrapped as
 * `{"version":"1","encoding":"bstring","compressed":true,"encoded":"<byte string>"}`.
 * The envelope JSON itself is again a byte string: base64 of it goes into SVG, the raw string into a PNG tEXt chunk.
 */
import { binaryToBytes, bytesToBinary, utf8Decode, utf8Encode } from "../util/bytes";
import { zlibCompress, zlibDecompress } from "../util/zlib";

interface Envelope {
	version?: string;
	encoding?: string;
	compressed?: boolean;
	encoded?: string;
}

/** Latin-1 string (JSON text of the envelope) for the given payload JSON. */
export function encodeEnvelope(payloadJson: string): string {
	const envelope: Envelope = {
		version: "1",
		encoding: "bstring",
		compressed: true,
		encoded: bytesToBinary(zlibCompress(utf8Encode(payloadJson))),
	};
	return JSON.stringify(envelope);
}

/**
 * Inverse of `encodeEnvelope`. Also accepts the legacy un-enveloped form (plain scene JSON), which
 * Excalidraw still reads (scene/export.ts:1236, data/image.ts:54).
 */
export function decodeEnvelope(text: string): string {
	const parsed: unknown = JSON.parse(text);
	if (typeof parsed !== "object" || parsed === null) throw new Error("Invalid payload");
	const env = parsed as Envelope & { type?: string };
	if (typeof env.encoded !== "string") {
		if (env.type === "excalidraw") return text;
		throw new Error("Payload has no encoded data");
	}
	if (env.encoding !== "bstring") throw new Error(`Unknown payload encoding "${String(env.encoding)}"`);
	const bytes = binaryToBytes(env.encoded);
	return utf8Decode(env.compressed ? zlibDecompress(bytes) : bytes);
}
