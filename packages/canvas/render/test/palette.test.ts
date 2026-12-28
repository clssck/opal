import { describe, expect, test } from "bun:test";
import {
	DARK_CANVAS,
	DIM_CANVAS,
	darkColor,
	dimColor,
	textInk,
	themeBackground,
	themeColors,
	themeInk,
	tintSvg,
} from "../src/palette";

/** WCAG contrast of two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
	const lum = (hex: string) => {
		const [r, g, b] = [1, 3, 5].map((i) => {
			const s = parseInt(hex.slice(i, i + 2), 16) / 255;
			return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
		});
		return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
	};
	const [x, y] = [lum(a), lum(b)];
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe("dimColor", () => {
	test("black ink becomes the theme text colour and white paper the canvas", () => {
		expect(dimColor("#000000")).toBe("#abb2bf");
		expect(dimColor("#ffffff")).toBe(DIM_CANVAS);
		expect(dimColor("#fff")).toBe(DIM_CANVAS);
	});

	test("the default ink reads on the canvas", () => {
		expect(contrast(dimColor("#1e1e1e"), DIM_CANVAS)).toBeGreaterThan(6);
	});

	test("coloured ink keeps its hue and is lifted to readable contrast", () => {
		for (const c of ["#e03131", "#2f9e44", "#1971c2", "#f08c00", "#6741d9"]) {
			const out = dimColor(c);
			expect(contrast(out, DIM_CANVAS)).toBeGreaterThanOrEqual(4);
		}
		const red = dimColor("#e03131");
		expect(parseInt(red.slice(1, 3), 16)).toBeGreaterThan(parseInt(red.slice(3, 5), 16));
	});

	test("pale fills become a dark wash so ink on them still reads", () => {
		const note = dimColor("#ffec99");
		expect(contrast(note, DIM_CANVAS)).toBeLessThan(2);
		expect(contrast(dimColor("#1e1e1e"), note)).toBeGreaterThan(4.5);
	});

	test("alpha survives and unknown colours pass through", () => {
		expect(dimColor("#1e1e1e24")).toMatch(/^#[0-9a-f]{6}24$/);
		expect(dimColor("rgba(0, 0, 0, 0.5)")).toBe("#abb2bf80");
		expect(dimColor("transparent")).toBe("transparent");
	});
});

describe("text and backgrounds in the dim theme", () => {
	test("black labels stay readable on fills of any brightness", () => {
		for (const fill of ["#ffa94d", "#e8590c", "#5a8cbf", "#f783ac", "#ffec99", "#ffffff"]) {
			expect(contrast(textInk(dimColor, "#1e1e1e", fill), dimColor(fill))).toBeGreaterThanOrEqual(3);
		}
		expect(textInk(dimColor, "#1e1e1e")).toBe(dimColor("#1e1e1e"));
		expect(textInk(undefined, "#1e1e1e", "#ffa94d")).toBe("#1e1e1e");
	});

	test("a mid-tone background goes dark enough for the ink; others keep their mapping", () => {
		for (const background of ["#a18072", "#999999", "#f8f1ee"]) {
			expect(contrast(dimColor("#1e1e1e"), themeBackground("dim", background))).toBeGreaterThanOrEqual(4.5);
		}
		expect(themeBackground("dim", "#ffffff")).toBe(DIM_CANVAS);
		expect(themeBackground("dim", "#000000")).toBe(dimColor("#000000"));
		expect(themeBackground("light", "#a18072")).toBe("#a18072");
	});
});

describe("darkColor", () => {
	test("matches CSS invert(0.93) hue-rotate(180deg): paper lands on #121212, black ink on #ededed", () => {
		expect(darkColor("#ffffff")).toBe("#121212");
		expect(darkColor("#000000")).toBe("#ededed");
		expect(DARK_CANVAS).toBe("#121212");
	});

	test("hues survive the inversion and alpha is kept", () => {
		const [r, g, b] = [1, 3, 5].map((i) => parseInt(darkColor("#e03131").slice(i, i + 2), 16));
		expect(r).toBeGreaterThan(g! + 40);
		expect(r).toBeGreaterThan(b! + 40);
		expect(darkColor("#1e1e1e24")).toMatch(/^#[0-9a-f]{6}24$/);
		expect(darkColor("transparent")).toBe("transparent");
	});
});

describe("theme colour rule", () => {
	/** A brand logo with dark text (like the dbt wordmark), an orange mark and an unstyled shape: no `currentColor`. */
	const LOGO =
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 196"><path fill="#262a38" d="M0 0h10v10z"/><path fill="#FF694A" d="M20 0h10v10z"/><path d="M80 0h10v10z"/></svg>';
	/** A single-tone glyph and a data-pack icon (theme ink outline, brand accent fill). */
	const GLYPH = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 3h18"/></svg>';
	const DATA =
		'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path fill="#29b5e8" fill-opacity=".22" d="M5 5h14v14H5z"/><path d="M3 3h18"/></svg>';

	test("scene colours are mapped by dim and dark, and left alone in light", () => {
		expect(themeColors("light")).toBeUndefined();
		expect(themeColors("dim")).toBe(dimColor);
		expect(themeColors("dark")).toBe(darkColor);
	});

	test("the ink is black pushed through the theme's map", () => {
		expect(themeInk("light")).toBeUndefined();
		expect(themeInk("dim")).toBe("#abb2bf");
		expect(themeInk("dark")).toBe("#ededed");
	});

	test("artwork without currentColor comes back byte for byte in every theme", () => {
		for (const theme of ["light", "dim", "dark"] as const) {
			const ink = themeInk(theme);
			expect(ink === undefined ? LOGO : tintSvg(LOGO, ink)).toBe(LOGO);
		}
	});

	test("currentColor glyphs take the ink and nothing else changes", () => {
		expect(tintSvg(GLYPH, "#ededed")).toBe(
			'<svg color="#ededed" viewBox="0 0 24 24" fill="currentColor"><path d="M3 3h18"/></svg>',
		);
		const data = tintSvg(DATA, "#abb2bf");
		expect(data).toContain('<svg color="#abb2bf" ');
		expect(data).toContain('fill="#29b5e8"');
		expect(data.replace(' color="#abb2bf"', "")).toBe(DATA);
	});

	test("an authored root colour is replaced, not duplicated", () => {
		expect(tintSvg('<svg color="#123456" stroke="currentColor"/>', "#ededed")).toBe(
			'<svg color="#ededed" stroke="currentColor"/>',
		);
	});
});
