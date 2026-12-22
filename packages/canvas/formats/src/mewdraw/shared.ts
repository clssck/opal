/** Key names, defaults and number handling shared by the `.mewdraw` writer and reader. */
import {
	createConnector,
	createFrame,
	createFreedraw,
	createImage,
	createShape,
	createTable,
	createText,
	defaultDefaults,
} from "@opal/canvas-editor";
import type {
	ArrowHead,
	Element,
	FillStyle,
	FontFamily,
	Id,
	Roughness,
	Style,
	StrokeStyle,
	TextAlign,
	VerticalAlign,
} from "@opal/canvas-model";

export const FORMAT_VERSION = 1;

/** File key of each style field. */
export const STYLE_KEYS: Readonly<Record<keyof Style, string>> = {
	stroke: "stroke",
	fill: "fill",
	fillStyle: "fill_style",
	strokeWidth: "stroke_width",
	strokeStyle: "stroke_style",
	roughness: "roughness",
	radius: "radius",
	opacity: "opacity",
	fontFamily: "font",
	fontSize: "font_size",
	textColor: "text_color",
	textAlign: "text_align",
	verticalAlign: "vertical_align",
};

export const FILL_STYLES: readonly FillStyle[] = ["none", "solid", "hachure", "cross-hatch", "zigzag"];
export const STROKE_STYLES: readonly StrokeStyle[] = ["solid", "dashed", "dotted"];
export const ROUGHNESS: readonly Roughness[] = [0, 1, 2];
export const FONTS: readonly FontFamily[] = ["hand", "sans", "mono"];
export const TEXT_ALIGNS: readonly TextAlign[] = ["left", "center", "right"];
export const VERTICAL_ALIGNS: readonly VerticalAlign[] = ["top", "middle", "bottom"];

export const SIDES = ["top", "right", "bottom", "left"] as const;
export type AttachSide = (typeof SIDES)[number] | "center";

/** Anchor (box fractions) of the middle of each side. */
export const SIDE_ANCHOR: Readonly<Record<Exclude<AttachSide, "center">, readonly [number, number]>> = {
	top: [0.5, 0],
	right: [1, 0.5],
	bottom: [0.5, 1],
	left: [0, 0.5],
};

/** Arrowheads that carry no direction: they state cardinality (ERD crow's feet). */
export const CARDINALITY_HEADS: readonly ArrowHead[] = [
	"one",
	"many",
	"one-only",
	"zero-or-one",
	"one-or-many",
	"zero-or-many",
];

/** Arrowheads that point: they give a connector a direction. Dots, bars and diamonds are markers only. */
export const POINTING_HEADS: readonly ArrowHead[] = ["arrow", "triangle", "triangle-outline"];

const defaults = defaultDefaults();
const BOX = { x: 0, y: 0, w: 10, h: 10 };
const styleCache = new Map<string, Style>();

/** Style a new element of this kind starts with in the editor; files store only the differences from it. */
export function typeStyle(type: Element["type"], routing?: string): Style {
	const key = type === "connector" ? `connector:${routing ?? "straight"}` : type;
	let style = styleCache.get(key);
	if (!style) {
		switch (type) {
			case "shape":
				style = createShape("rectangle", BOX, defaults).style;
				break;
			case "text":
				style = createText(0, 0, "x", defaults).style;
				break;
			case "connector":
				style = createConnector(
					[
						[0, 0],
						[1, 1],
					],
					defaults,
					{ routing: routing === "elbow" || routing === "curved" ? routing : "straight" },
				).style;
				break;
			case "freedraw":
				style = createFreedraw(
					[
						[0, 0],
						[1, 1],
					],
					[],
					defaults,
				).style;
				break;
			case "image":
				style = createImage({ id: "x", mime: "image/png", width: 1, height: 1 }, BOX, defaults).style;
				break;
			case "frame":
				style = createFrame(BOX, defaults).style;
				break;
			case "table":
				style = createTable(0, 0, "x", [], defaults).style;
				break;
		}
		styleCache.set(key, style);
	}
	return style;
}

/** Rounds geometry to `precision` decimals; `exact` keeps every digit. */
export type Rounder = (value: number) => number;

export function rounder(precision: number | "exact"): Rounder {
	if (precision === "exact") return (v) => v;
	const k = 10 ** precision;
	return (v) => {
		const r = Math.round(v * k) / k;
		return Object.is(r, -0) ? 0 : r;
	};
}

/** Stable 32-bit FNV-1a hash. */
export function fnv(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

/** Lower-case ASCII slug: accents stripped, runs of other characters become one hyphen. */
export function slug(text: string, max = 24): string {
	const s = text
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return s.slice(0, max).replace(/-+$/, "");
}

/** Text an element shows, for naming and for the meaning section. */
export function textOf(el: Element): string {
	switch (el.type) {
		case "text":
			return el.text;
		case "frame":
		case "table":
			return el.name;
		case "shape":
		case "connector":
		case "image":
			return el.label?.text ?? "";
		default:
			return "";
	}
}

/** Readable ids of every element: slug of its text plus a four-character suffix hashed from the real id. */
export function assignRefs(elements: readonly Element[]): Map<Id, string> {
	const refs = new Map<Id, string>();
	const used = new Set<string>();
	const pick = (base: string, id: Id): string => {
		for (let n = 0; ; n++) {
			const suffix = fnv(n === 0 ? id : `${id}#${n}`)
				.toString(36)
				.padStart(4, "0")
				.slice(-4);
			const ref = `${base}-${suffix}`;
			if (!used.has(ref)) {
				used.add(ref);
				return ref;
			}
		}
	};
	for (const el of elements) {
		if (el.type !== "connector") refs.set(el.id, pick(slug(textOf(el)) || el.type, el.id));
	}
	for (const el of elements) {
		if (el.type !== "connector") continue;
		const from = el.start ? refs.get(el.start.elementId) : undefined;
		const to = el.end ? refs.get(el.end.elementId) : undefined;
		const base =
			from && to
				? `${from.slice(0, -5)}-to-${to.slice(0, -5)}`.slice(0, 40)
				: slug(el.label?.text ?? "") || "connector";
		refs.set(el.id, pick(base.replace(/-+$/, "") || "connector", el.id));
	}
	return refs;
}
