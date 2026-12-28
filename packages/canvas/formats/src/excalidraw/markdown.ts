/**
 * Drawings saved by the Obsidian Excalidraw plugin: a Markdown note whose `Drawing` section holds the scene in a
 * `json` fence, or LZ-compressed as base64 in a `compressed-json` fence.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const MAX_SCENE = 32 * 1024 * 1024;
// Markdown linters put blank lines around headings and fences.
const DRAWING = /^#{1,2} Drawing[ \t]*\r?\n(?:[ \t]*\r?\n)*```(compressed-json|json)[ \t]*\r?\n([\s\S]*?)\r?\n```/gm;

/** Decode LZ-string's base64 format. The output is bounded because a tiny payload can expand without limit. */
function decompress(input: string): string {
	const packed = input.replace(/\s+/g, "");
	let next = 0;
	let value = 0;
	let mask = 0;
	const read = (count: number): number => {
		let result = 0;
		for (let bit = 0; bit < count; bit++) {
			if (!mask) {
				value = next < packed.length ? ALPHABET.indexOf(packed[next++]!) : -1;
				if (value < 0) throw new Error("The compressed drawing is damaged.");
				mask = 32;
			}
			if (value & mask) result |= 1 << bit;
			mask >>= 1;
		}
		return result;
	};

	// Codes 0 and 1 introduce an 8- or 16-bit character and 2 ends the stream, so entries start at 3.
	const entries: string[] = ["", "", ""];
	const output: string[] = [];
	let length = 0;
	let previous = "";
	let width = 2;
	let room = 1;
	const add = (entry: string) => {
		entries.push(entry);
		if (--room === 0) room = 2 ** width++;
	};
	for (;;) {
		let code = read(width);
		if (code === 2) return output.join("");
		if (code < 2) {
			const character = String.fromCharCode(read(code ? 16 : 8));
			code = entries.length;
			add(character);
		}
		const entry = entries[code] ?? (code === entries.length && previous ? previous + previous[0]! : undefined);
		if (!entry) throw new Error("The compressed drawing is damaged.");
		length += entry.length;
		if (length > MAX_SCENE) throw new Error("The drawing is too large.");
		output.push(entry);
		if (previous) add(previous + entry[0]!);
		previous = entry;
	}
}

/** The Excalidraw scene JSON stored in a note. */
export function excalidrawFromMarkdown(note: string): string {
	const drawing = [...note.matchAll(DRAWING)].at(-1);
	if (!drawing) throw new Error("This note has no Excalidraw drawing.");
	return drawing[1] === "json" ? drawing[2]! : decompress(drawing[2]!);
}
