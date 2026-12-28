import { currentDocument, makeElement } from "@opal/dom";
import type { FontFamily } from "@opal/canvas-model";

/**
 * Text metrics shared by the canvas renderer, SVG export, hit-testing and the editor, so a label
 * wraps identically everywhere. Widths come from a canvas 2D context when one exists and from a
 * deterministic estimate otherwise (tests, SSR).
 */

/** CSS family name of the self-hosted hand-drawn font (see fonts.ts). */
export const HAND_FAMILY = "Opal Hand";

export const FONT_STACKS: Record<FontFamily, string> = {
	hand: `"${HAND_FAMILY}", "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive`,
	sans: `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`,
	mono: `ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace`,
};

/** Line box height as a multiple of the font size. */
export const LINE_HEIGHT = 1.25;

/**
 * Alphabetic baseline offset below the line box centre, as a multiple of the font size. Canvas and
 * SVG both draw with an alphabetic baseline, so using this one constant keeps them identical.
 */
const BASELINE_FROM_CENTER = 0.34;

export function baselineY(lineTop: number, size: number): number {
	return lineTop + (size * LINE_HEIGHT) / 2 + size * BASELINE_FROM_CENTER;
}

export function fontString(family: FontFamily, size: number, weight: 400 | 700 = 400): string {
	return `${weight === 700 ? "bold " : ""}${size}px ${FONT_STACKS[family]}`;
}

export type TextMeasurer = (font: string, text: string) => number;

let measurer: TextMeasurer | null = null;
const widthCache = new Map<string, number>();
const CACHE_LIMIT = 8000;

let ctx2d: { font: string; measureText(t: string): { width: number } } | null | undefined;

function canvasContext(): typeof ctx2d {
	if (ctx2d !== undefined) return ctx2d;
	try {
		if (typeof OffscreenCanvas !== "undefined") ctx2d = new OffscreenCanvas(1, 1).getContext("2d");
		else if (typeof document !== "undefined") ctx2d = makeElement(currentDocument(), "canvas").getContext("2d");
		else ctx2d = null;
	} catch {
		ctx2d = null;
	}
	return ctx2d;
}

function defaultMeasure(font: string, text: string): number {
	const c = canvasContext();
	if (c) {
		c.font = font;
		return c.measureText(text).width;
	}
	const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
	const mono = /monospace/.test(font);
	return text.length * size * (mono ? 0.6 : 0.55);
}

/** Replace the measurement function (tests, alternative platforms). Pass null to restore the default. */
export function setTextMeasurer(m: TextMeasurer | null): void {
	measurer = m;
	widthCache.clear();
}

/** Drop cached widths; call after a font finishes loading. */
export function resetTextMetrics(): void {
	widthCache.clear();
	ctx2d = undefined;
}

export function textWidth(text: string, font: string): number {
	if (text === "") return 0;
	const key = `${font}\u0000${text}`;
	let w = widthCache.get(key);
	if (w === undefined) {
		w = (measurer ?? defaultMeasure)(font, text);
		if (widthCache.size >= CACHE_LIMIT) widthCache.clear();
		widthCache.set(key, w);
	}
	return w;
}

/**
 * Split text into lines no wider than `maxWidth`. Explicit newlines are kept; words that are wider
 * than the box on their own are broken by character. A non-positive `maxWidth` disables wrapping.
 * A whole paragraph or a single word may exceed `maxWidth` by `slack` before it is broken.
 */
export function wrapText(text: string, maxWidth: number, font: string, slack = 0): string[] {
	const out: string[] = [];
	for (const para of text.split("\n")) {
		if (maxWidth <= 0 || textWidth(para, font) <= maxWidth + slack) {
			out.push(para);
			continue;
		}
		let line = "";
		for (const token of para.match(/\S+\s*|\s+/g) ?? []) {
			const candidate = line + token;
			if (textWidth(candidate.trimEnd(), font) <= maxWidth) {
				line = candidate;
				continue;
			}
			if (line !== "") {
				out.push(line.trimEnd());
				line = "";
			}
			if (textWidth(token.trimEnd(), font) <= maxWidth + slack) {
				line = token;
				continue;
			}
			for (const ch of token.trimEnd()) {
				if (line !== "" && textWidth(line + ch, font) > maxWidth) {
					out.push(line);
					line = "";
				}
				line += ch;
			}
		}
		out.push(line.trimEnd());
	}
	return out;
}

export interface TextLayout {
	lines: string[];
	/** Widest line. */
	width: number;
	height: number;
	/** Line box height in scene units. */
	lineHeight: number;
}

export interface TextLayoutOptions {
	family: FontFamily;
	size: number;
	weight?: 400 | 700;
	/** Wrap width; omitted or <= 0 means no wrapping. */
	wrapWidth?: number;
	/** Let a line run slightly into the padding around a shape label instead of breaking it (see `labelSlack`). */
	slack?: boolean;
}

/**
 * How far a shape label may run into its padding. Fonts differ by a few percent between apps and systems, and a label
 * that fitted where it was drawn should not split a word over that. The cap stays inside the padding on both sides.
 */
function labelSlack(wrapWidth: number): number {
	return Math.min(wrapWidth * 0.06, 14);
}

export function layoutText(text: string, opts: TextLayoutOptions): TextLayout {
	const font = fontString(opts.family, opts.size, opts.weight ?? 400);
	const wrapWidth = opts.wrapWidth ?? 0;
	const lines = wrapText(text, wrapWidth, font, opts.slack ? labelSlack(wrapWidth) : 0);
	let width = 0;
	for (const l of lines) width = Math.max(width, textWidth(l, font));
	const lineHeight = opts.size * LINE_HEIGHT;
	return { lines, width, height: lines.length * lineHeight, lineHeight };
}

/** Smallest font size `fitFontSize` shrinks to; below it text is clipped by the caller instead of becoming unreadable. */
export const MIN_FIT_FONT_SIZE = 9;

/**
 * Largest whole font size from `opts.size` down to `MIN_FIT_FONT_SIZE` at which `text`, wrapped to `opts.wrapWidth`,
 * fits in `maxHeight`. Text that fits at `opts.size` keeps it; sticky notes shrink their text with this so a long
 * note never spills out of the paper.
 */
export function fitFontSize(text: string, opts: TextLayoutOptions, maxHeight: number): number {
	const fits = (size: number) => layoutText(text, { ...opts, size }).height <= maxHeight;
	let hi = Math.max(MIN_FIT_FONT_SIZE, Math.floor(opts.size));
	if (fits(hi)) return hi;
	let lo = MIN_FIT_FONT_SIZE;
	// Invariant: `hi` does not fit, `lo` is the fallback. Binary search for the largest size that fits.
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (fits(mid)) lo = mid;
		else hi = mid;
	}
	return lo;
}
