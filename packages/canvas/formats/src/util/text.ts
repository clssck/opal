/**
 * Deterministic text measurement used when a target format needs explicit text boxes (Excalidraw text
 * elements carry width and height) and no font is available to measure with.
 *
 * Latin glyph advances come from the Helvetica AFM table (units of 1/1000 em). The hand-drawn family
 * (Excalifont) is estimated as Helvetica widened by 8 %, the monospace family (Comic Shanns) as 0.6 em per
 * glyph, and full-width CJK / emoji code points as 1 em. Expected error against the real fonts: about
 * +-3 % for sans Latin text, +-15 % for the hand-drawn font, +-5 % for monospace; line height is exact
 * (1.25 for every Excalidraw family we emit).
 */
import type { FontFamily } from "@opal/canvas-model";

/** Excalidraw line height (unitless) for the font families this package emits (Excalifont, Nunito, Comic Shanns). */
export const LINE_HEIGHT = 1.25;

// Helvetica advance widths for U+0020..U+007E.
const HELVETICA = [
	278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
	556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
	722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
	556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
	260, 334, 584,
];

const FAMILY_SCALE: Record<FontFamily, number> = { hand: 1.08, sans: 1, mono: 1 };

function isWide(code: number): boolean {
	return (
		(code >= 0x1100 && code <= 0x115f) ||
		(code >= 0x2e80 && code <= 0xa4cf) ||
		(code >= 0xac00 && code <= 0xd7a3) ||
		(code >= 0xf900 && code <= 0xfaff) ||
		(code >= 0xfe30 && code <= 0xfe6f) ||
		(code >= 0xff00 && code <= 0xff60) ||
		(code >= 0xffe0 && code <= 0xffe6) ||
		code >= 0x1f000
	);
}

/** Advance of one code point in em. */
function advance(code: number, family: FontFamily): number {
	if (isWide(code)) return 1;
	if (family === "mono") return 0.6;
	const base = code >= 0x20 && code <= 0x7e ? HELVETICA[code - 0x20]! : 0.56 * 1000;
	return (base / 1000) * FAMILY_SCALE[family];
}

/** Width in px of a single line (no newline handling). */
export function lineWidth(line: string, family: FontFamily, size: number): number {
	let em = 0;
	for (const ch of line) em += advance(ch.codePointAt(0)!, family);
	return em * size;
}

export interface TextMetrics {
	lines: string[];
	width: number;
	height: number;
}

/** Size of text with explicit `\n` breaks. Empty text still occupies one line, like Excalidraw. */
export function measureText(text: string, family: FontFamily, size: number): TextMetrics {
	const lines = text.split("\n");
	let width = 0;
	for (const line of lines) width = Math.max(width, lineWidth(line, family, size));
	return { lines, width, height: lines.length * size * LINE_HEIGHT };
}

/** Greedy word wrap to `maxWidth`; words wider than the box are broken by character. A non-positive width disables wrapping. */
export function wrapText(text: string, maxWidth: number, family: FontFamily, size: number): string {
	if (!(maxWidth > 0)) return text;
	const out: string[] = [];
	for (const paragraph of text.split("\n")) {
		if (lineWidth(paragraph, family, size) <= maxWidth) {
			out.push(paragraph);
			continue;
		}
		let current = "";
		for (const word of paragraph.split(" ")) {
			const candidate = current === "" ? word : `${current} ${word}`;
			if (lineWidth(candidate, family, size) <= maxWidth) {
				current = candidate;
				continue;
			}
			if (current !== "") out.push(current);
			current = "";
			if (lineWidth(word, family, size) <= maxWidth) {
				current = word;
				continue;
			}
			for (const ch of word) {
				if (current !== "" && lineWidth(current + ch, family, size) > maxWidth) {
					out.push(current);
					current = "";
				}
				current += ch;
			}
		}
		out.push(current);
	}
	return out.join("\n");
}
