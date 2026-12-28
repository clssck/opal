/**
 * How the canvas shows a scene. `light` paints colours as authored; `dark` maps them the way CSS
 * `invert(0.93) hue-rotate(180deg)` would (`darkColor`); `dim` repaints them for a dark-grey canvas (`dimColor`), since an
 * inversion cannot land on a chosen colour. The map applies to scene colours only: images (logos, cloud icons, photos)
 * keep their authored colours in every theme, and SVG `currentColor` takes the theme's ink (`themeInk`, `tintSvg`), so
 * single-tone glyphs follow the theme while brand artwork never changes.
 */
export type CanvasTheme = "light" | "dim" | "dark";

/** Canvas colour of the dim theme. */
export const DIM_CANVAS = "#282c34";

type Rgb = [number, number, number];

/** Default ink (near-black strokes and text) on the dim canvas. */
const INK: Rgb = [0xab, 0xb2, 0xbf];
const PAPER: Rgb = [0x28, 0x2c, 0x34];

/** Lowest contrast against the dim canvas a coloured stroke or text is lifted to. */
const MIN_CONTRAST = 4;
/** Lowest contrast the default ink keeps on a pale fill once it is turned into a dark wash. */
const WASH_CONTRAST = 5;
/** Below this contrast a label's themed colour gives way to its authored one (see `textInk`). */
const LABEL_CONTRAST = 3;

function parse(c: string): { rgb: Rgb; alpha: number } | null {
	const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c);
	if (hex) {
		let h = hex[1]!;
		if (h.length <= 4) h = h.replace(/./g, "$&$&");
		const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
		return { rgb: [n(0), n(2), n(4)], alpha: h.length === 8 ? n(6) / 255 : 1 };
	}
	const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(c);
	if (fn) {
		const a = fn[4];
		const alpha = a === undefined ? 1 : a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
		return { rgb: [Number(fn[1]), Number(fn[2]), Number(fn[3])], alpha };
	}
	return null;
}

function toHex([r, g, b]: Rgb, alpha: number): string {
	const h = (n: number) =>
		Math.round(Math.min(255, Math.max(0, n)))
			.toString(16)
			.padStart(2, "0");
	return `#${h(r)}${h(g)}${h(b)}${alpha < 1 ? h(alpha * 255) : ""}`;
}

function toHsl([r, g, b]: Rgb): [number, number, number] {
	const [R, G, B] = [r / 255, g / 255, b / 255];
	const max = Math.max(R, G, B);
	const min = Math.min(R, G, B);
	const l = (max + min) / 2;
	const d = max - min;
	if (d === 0) return [0, 0, l];
	const s = d / (1 - Math.abs(2 * l - 1));
	const h = max === R ? ((G - B) / d + 6) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
	return [h * 60, s, l];
}

function fromHsl(h: number, s: number, l: number): Rgb {
	const c = (1 - Math.abs(2 * l - 1)) * s;
	const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
	const m = l - c / 2;
	const [r, g, b] =
		h < 60
			? [c, x, 0]
			: h < 120
				? [x, c, 0]
				: h < 180
					? [0, c, x]
					: h < 240
						? [0, x, c]
						: h < 300
							? [x, 0, c]
							: [c, 0, x];
	return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

function luminance([r, g, b]: Rgb): number {
	const lin = (v: number) => {
		const s = v / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgb, b: Rgb): number {
	const [x, y] = [luminance(a), luminance(b)];
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Pale tints (fills, sticky notes) become a dark wash of the same hue, dark enough that default ink on it reads. */
function wash(h: number, s: number): Rgb {
	let L = 0.24;
	let out = fromHsl(h, s * 0.4, L);
	while (contrast(out, INK) < WASH_CONTRAST && L > 0.1) {
		L -= 0.01;
		out = fromHsl(h, s * 0.4, L);
	}
	return out;
}

function dimRgb(rgb: Rgb): Rgb {
	const [h, s, l] = toHsl(rgb);
	// Greys swap ends: black ink becomes the theme's text colour and white paper becomes the canvas. The curve keeps
	// mid greys (muted strokes, captions) about as far from the canvas as they were from white paper.
	if (s < 0.18 || l < 0.06 || l > 0.97) {
		const t = l ** 1.6;
		return [INK[0] + (PAPER[0] - INK[0]) * t, INK[1] + (PAPER[1] - INK[1]) * t, INK[2] + (PAPER[2] - INK[2]) * t];
	}
	if (l > 0.7) return wash(h, s);
	// Coloured ink keeps its hue and is lifted until it stands out from the canvas.
	let L = l;
	let out = fromHsl(h, s, L);
	while (contrast(out, PAPER) < MIN_CONTRAST && L < 0.85) {
		L += 0.02;
		out = fromHsl(h, s, L);
	}
	return out;
}

const cache = new Map<string, string>();

/** `color` as painted on the dim canvas; colours it cannot parse (named colours, `transparent`) pass through. */
export function dimColor(color: string): string {
	let out = cache.get(color);
	if (out === undefined) {
		const p = parse(color.trim());
		out = p ? toHex(dimRgb(p.rgb), p.alpha) : color;
		cache.set(color, out);
	}
	return out;
}

/** Strength of the dark theme's inversion: white paper lands on #121212, black ink on #ededed. */
const DARK_INVERT = 0.93;

/** CSS `invert(0.93)` then `hue-rotate(180deg)` (filter-effects matrices, sRGB), so colours keep their hue. */
function darkRgb([r, g, b]: Rgb): Rgb {
	const inv = (v: number) => DARK_INVERT - ((2 * DARK_INVERT - 1) * v) / 255;
	const [R, G, B] = [inv(r), inv(g), inv(b)];
	return [
		(-0.574 * R + 1.43 * G + 0.144 * B) * 255,
		(0.426 * R + 0.43 * G + 0.144 * B) * 255,
		(0.426 * R + 1.43 * G - 0.856 * B) * 255,
	];
}

const darkCache = new Map<string, string>();

/** `color` as painted on the dark canvas; colours it cannot parse (named colours, `transparent`) pass through. */
export function darkColor(color: string): string {
	let out = darkCache.get(color);
	if (out === undefined) {
		const p = parse(color.trim());
		out = p ? toHex(darkRgb(p.rgb), p.alpha) : color;
		darkCache.set(color, out);
	}
	return out;
}

/** Canvas colour of the dark theme (white paper through `darkColor`). */
export const DARK_CANVAS = darkColor("#ffffff");

/** Maps authored scene colours to what `theme` paints; undefined for `light`, which paints them as authored. */
export function themeColors(theme: CanvasTheme): ((color: string) => string) | undefined {
	return theme === "dim" ? dimColor : theme === "dark" ? darkColor : undefined;
}

/**
 * Scene background as painted in `theme`. The dim map keeps mid-tone colours bright, which suits strokes but not a
 * canvas: one that was light enough for black ink becomes a dark wash, so the lightened ink still reads on it.
 */
export function themeBackground(theme: CanvasTheme, background: string): string {
	const map = themeColors(theme);
	if (!map) return background;
	const shown = map(background);
	const from = parse(background.trim());
	const to = parse(shown);
	if (theme !== "dim" || !from || !to) return shown;
	const forDarkInk = contrast(from.rgb, [0, 0, 0]) > contrast(from.rgb, [255, 255, 255]);
	if (!forDarkInk || contrast(to.rgb, INK) >= WASH_CONTRAST) return shown;
	const [h, s] = toHsl(from.rgb);
	return toHex(wash(h, s), from.alpha);
}

/**
 * Text `color` mapped by `map`, kept readable on the solid fill `on` (authored colour). Mid-tone fills stay bright in
 * the dark themes while black text turns light; there the authored colour is used when it reads better.
 */
export function textInk(map: ((color: string) => string) | undefined, color: string, on?: string): string {
	if (!map) return color;
	const shown = map(color);
	if (on === undefined) return shown;
	const fill = parse(map(on));
	const ink = parse(shown);
	const authored = parse(color.trim());
	if (!fill || !ink || !authored) return shown;
	const current = contrast(ink.rgb, fill.rgb);
	return current < LABEL_CONTRAST && contrast(authored.rgb, fill.rgb) > current ? color : shown;
}

/** Colour SVG `currentColor` paints in `theme` (black ink through the theme's map); undefined for `light`. */
export function themeInk(theme: CanvasTheme): string | undefined {
	return themeColors(theme)?.("#000000");
}

/**
 * SVG markup whose `currentColor` paints `ink`: the root element's `color` is set, nothing else changes. Explicit
 * colours (brand artwork, accents) are kept as authored; SVGs that never use `currentColor` come back unchanged.
 */
export function tintSvg(svg: string, ink: string): string {
	if (!/currentcolor/i.test(svg)) return svg;
	return svg.replace(/<svg\b[^>]*>/i, (tag) =>
		tag.replace(/\scolor\s*=\s*(["'])[^"']*\1/i, "").replace(/^<svg/i, `<svg color="${ink}"`),
	);
}
