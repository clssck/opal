/**
 * Ascending fractional-index keys for Excalidraw element ordering. This is the integer-part sequence of the
 * rocicorp/fractional-indexing algorithm (CC0, https://github.com/rocicorp/fractional-indexing): "a0".."az",
 * then "b00".."bzz", and so on. Excalidraw validates `index` strictly ascending with this key format
 * (packages/element/src/fractionalIndex.ts).
 */
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function incrementInteger(x: string): string | null {
	const head = x[0]!;
	const digs = x.slice(1).split("");
	let carry = true;
	for (let i = digs.length - 1; carry && i >= 0; i--) {
		const d = DIGITS.indexOf(digs[i]!) + 1;
		if (d === DIGITS.length) {
			digs[i] = "0";
		} else {
			digs[i] = DIGITS[d]!;
			carry = false;
		}
	}
	if (!carry) return head + digs.join("");
	if (head === "Z") return "a0";
	if (head === "z") return null;
	const h = String.fromCharCode(head.charCodeAt(0) + 1);
	if (h > "a") digs.push("0");
	else digs.pop();
	return h + digs.join("");
}

/** `count` strictly ascending keys, the first being "a0". */
export function fractionalIndices(count: number): string[] {
	const keys: string[] = [];
	let key: string | null = "a0";
	for (let i = 0; i < count; i++) {
		if (key === null) throw new Error("fractional index space exhausted");
		keys.push(key);
		key = incrementInteger(key);
	}
	return keys;
}
