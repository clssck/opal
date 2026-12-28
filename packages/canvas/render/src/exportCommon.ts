import type { Box, Element, Id, Scene } from "@opal/canvas-model";
import { DrawableCache } from "./drawable";
import { localRectToScene } from "./geometry";
import { themeBackground, themeColors, themeInk, type CanvasTheme } from "./palette";
import type { Drawable } from "./types";

export interface ExportOptions {
	/** Export only these elements (their frames' clipping still applies). Default: the whole scene. */
	elementIds?: readonly Id[];
	/** Margin around the content in scene units. Default 16. */
	padding?: number;
	/** `true` paints the scene background, a string paints that colour, `false` is transparent. Default true. */
	background?: boolean | string;
	/** Export exactly this scene-space box instead of the padded content bounds (`padding` is then ignored). */
	box?: Box;
	/**
	 * Colour the picture for this canvas theme: scene colours are mapped as on screen, `currentColor` glyphs take the
	 * theme's ink, and images keep the colours they were authored in. Default `light` (colours as authored).
	 */
	theme?: CanvasTheme;
}

export interface ExportLayout {
	elements: Element[];
	drawables: Map<Id, Drawable>;
	/** Content bounds including padding, scene space. */
	box: Box;
	/** Colour used for the background and for knock-out fills. */
	backgroundColor: string;
	/** Whether the background is painted at all. */
	paintBackground: boolean;
	/** Maps authored scene colours to the theme's; undefined paints them as authored. */
	color: ((color: string) => string) | undefined;
	/** What `currentColor` paints in SVG images; undefined leaves it as authored. */
	ink: string | undefined;
}

/** Pick elements in z-order, build their drawables and compute the padded content box. */
export function layoutExport(scene: Scene, opts: ExportOptions): ExportLayout {
	const wanted = opts.elementIds ? new Set(opts.elementIds) : null;
	const elements = scene.elements.filter((el) => !wanted || wanted.has(el.id));
	const cache = new DrawableCache();
	const drawables = new Map<Id, Drawable>();
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const el of elements) {
		// The link badge is an on-canvas affordance; pictures are exported without it.
		const d = cache.get(el.link ? { ...el, link: undefined } : el);
		drawables.set(el.id, d);
		const b = localRectToScene(el, d.bounds);
		minX = Math.min(minX, b.x);
		minY = Math.min(minY, b.y);
		maxX = Math.max(maxX, b.x + b.w);
		maxY = Math.max(maxY, b.y + b.h);
	}
	const pad = opts.padding ?? 16;
	if (minX === Infinity) {
		minX = 0;
		minY = 0;
		maxX = 0;
		maxY = 0;
	}
	const bg = opts.background ?? true;
	const theme = opts.theme ?? "light";
	const background = typeof bg === "string" ? bg : scene.settings.background;
	return {
		elements,
		drawables,
		box: opts.box ?? {
			x: minX - pad,
			y: minY - pad,
			w: Math.max(1, maxX - minX + pad * 2),
			h: Math.max(1, maxY - minY + pad * 2),
		},
		backgroundColor: themeBackground(theme, background),
		paintBackground: bg !== false,
		color: themeColors(theme),
		ink: themeInk(theme),
	};
}
