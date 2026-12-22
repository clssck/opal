/** Byte/string helpers shared by every codec. No DOM and no Node APIs: only TextEncoder, btoa and atob. */

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

export function utf8Encode(text: string): Uint8Array {
	return encoder.encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
	return decoder.decode(bytes);
}

const CHUNK = 0x8000;

/** One char per byte (code units 0..255), the "byte string" Excalidraw and draw.io pass through btoa. */
export function bytesToBinary(bytes: Uint8Array): string {
	let out = "";
	for (let i = 0; i < bytes.length; i += CHUNK) {
		out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
	}
	return out;
}

export function binaryToBytes(binary: string): Uint8Array {
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i) & 0xff;
	return out;
}

export function base64Encode(bytes: Uint8Array): string {
	return btoa(bytesToBinary(bytes));
}

/** Accepts standard and URL-safe alphabets, with or without padding and with embedded whitespace. */
export function base64Decode(text: string): Uint8Array {
	let clean = text.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
	while (clean.length % 4 !== 0) clean += "=";
	return binaryToBytes(atob(clean));
}

export function utf8ToBase64(text: string): string {
	return base64Encode(utf8Encode(text));
}

export function base64ToUtf8(text: string): string {
	return utf8Decode(base64Decode(text));
}

/** Concatenate byte arrays into one buffer. */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const p of parts) total += p.length;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const p of parts) {
		out.set(p, offset);
		offset += p.length;
	}
	return out;
}

/** 53-bit string hash (cyrb53). Deterministic across runtimes; used for change signatures and stable seeds. */
export function hash53(text: string, seed = 0): number {
	let h1 = 0xdeadbeef ^ seed;
	let h2 = 0x41c6ce57 ^ seed;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Positive 31-bit integer derived from a string, for Excalidraw `seed` and `versionNonce`. */
export function hashInt31(text: string, salt = 0): number {
	return (hash53(text, salt) % 2147483646) + 1;
}

export function hashHex(text: string): string {
	return hash53(text).toString(36);
}
