/**
 * Stable per-element seed for rough.js: FNV-1a of the element id. Redraws, exports and other
 * browsers get the same wobble because nothing random is involved. rough.js treats seed 0 as
 * "pick a random one", so the result is always at least 1.
 */
export function seedFor(id: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < id.length; i++) {
		h ^= id.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 1 || 1;
}
