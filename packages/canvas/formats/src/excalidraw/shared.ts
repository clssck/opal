/**
 * Mappings shared by the Excalidraw exporter and importer: font ids, arrowhead names, corner radius,
 * polygon outlines for shapes Excalidraw lacks, the `customData.mewdraw` payload, and the change signature
 * that tells an untouched round-tripped element from one edited in Excalidraw.
 */
import type { ArrowHead, FontFamily, ShapeKind } from "@opal/canvas-model";
import { isObject } from "../common/scene";
import { hashHex } from "../util/bytes";
import type { ExcalidrawElement } from "./types";

/**
 * Excalidraw font family ids (packages/common/src/constants.ts:146). Hand-drawn = Excalifont (5),
 * normal = Nunito (6), code = Comic Shanns (8): the three families offered by the current font picker.
 */
export const FONT_IDS: Record<FontFamily, number> = { hand: 5, sans: 6, mono: 8 };

const FONT_CLASS: Record<number, FontFamily> = {
	1: "hand", // Virgil
	2: "sans", // Helvetica
	3: "mono", // Cascadia
	5: "hand", // Excalifont
	6: "sans", // Nunito
	7: "sans", // Lilita One
	8: "mono", // Comic Shanns
	9: "sans", // Liberation Sans
	10: "sans", // Assistant
};

export function fontFromId(id: unknown): FontFamily {
	return (typeof id === "number" ? FONT_CLASS[id] : undefined) ?? "hand";
}

/**
 * Arrowhead names. `crowfoot_*` are the legacy names that every Excalidraw release accepts (current master
 * normalises them to `cardinality_*`, packages/element/src/arrowheads.ts:3); the three kinds that only exist
 * in the new vocabulary use `cardinality_*`.
 */
export const HEAD_TO_EXCALIDRAW: Record<ArrowHead, string | null> = {
	none: null,
	arrow: "arrow",
	triangle: "triangle",
	"triangle-outline": "triangle_outline",
	dot: "circle",
	"circle-outline": "circle_outline",
	bar: "bar",
	diamond: "diamond",
	"diamond-outline": "diamond_outline",
	one: "crowfoot_one",
	many: "crowfoot_many",
	"one-only": "cardinality_exactly_one",
	"zero-or-one": "cardinality_zero_or_one",
	"one-or-many": "crowfoot_one_or_many",
	"zero-or-many": "cardinality_zero_or_many",
};

const EXCALIDRAW_TO_HEAD: Record<string, ArrowHead> = {
	arrow: "arrow",
	bar: "bar",
	circle: "dot",
	dot: "dot",
	circle_outline: "circle-outline",
	triangle: "triangle",
	triangle_outline: "triangle-outline",
	diamond: "diamond",
	diamond_outline: "diamond-outline",
	crowfoot_one: "one",
	crowfoot_many: "many",
	crowfoot_one_or_many: "one-or-many",
	cardinality_one: "one",
	cardinality_many: "many",
	cardinality_one_or_many: "one-or-many",
	cardinality_exactly_one: "one-only",
	cardinality_zero_or_one: "zero-or-one",
	cardinality_zero_or_many: "zero-or-many",
};

export function headFromExcalidraw(name: unknown): ArrowHead {
	return typeof name === "string" ? (EXCALIDRAW_TO_HEAD[name] ?? "arrow") : "none";
}

/** Excalidraw's `getCornerRadius` (packages/element/src/utils.ts:528): proportional 25 % or adaptive fixed radius. */
export function cornerRadius(minSide: number, roundness: { type: number; value?: number } | null): number {
	if (!roundness) return 0;
	if (roundness.type === 3) {
		const fixed = roundness.value ?? 32;
		return minSide <= fixed / 0.25 ? minSide * 0.25 : fixed;
	}
	return minSide * 0.25;
}

type Pt = [number, number];

function normalizeToBox(pts: Pt[], w: number, h: number): Pt[] {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const [x, y] of pts) {
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	}
	const sx = maxX > minX ? w / (maxX - minX) : 1;
	const sy = maxY > minY ? h / (maxY - minY) : 1;
	return pts.map(([x, y]) => [(x - minX) * sx, (y - minY) * sy]);
}

function arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number, steps: number): Pt[] {
	const out: Pt[] = [];
	for (let i = 0; i <= steps; i++) {
		const t = from + ((to - from) * i) / steps;
		out.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
	}
	return out;
}

/**
 * Closed outline (first point repeated at the end) of a shape kind Excalidraw has no element for, in box-local
 * coordinates. The outline always touches all four sides of the `w` x `h` box so the polygon's bounding box
 * equals the Mewdraw box and geometry survives a round trip.
 */
export function shapeOutline(kind: ShapeKind, w: number, h: number): Pt[] {
	let pts: Pt[];
	switch (kind) {
		case "triangle":
			pts = [
				[w / 2, 0],
				[w, h],
				[0, h],
			];
			break;
		case "parallelogram": {
			const s = w * 0.2;
			pts = [
				[s, 0],
				[w, 0],
				[w - s, h],
				[0, h],
			];
			break;
		}
		case "hexagon": {
			const s = w * 0.25;
			pts = [
				[s, 0],
				[w - s, 0],
				[w, h / 2],
				[w - s, h],
				[s, h],
				[0, h / 2],
			];
			break;
		}
		case "cylinder": {
			const ry = h * 0.12;
			pts = [...arc(w / 2, ry, w / 2, ry, Math.PI, 2 * Math.PI, 16), ...arc(w / 2, h - ry, w / 2, ry, 0, Math.PI, 16)];
			break;
		}
		case "document": {
			const a = h * 0.1;
			const wave: Pt[] = [];
			for (let i = 0; i <= 24; i++) {
				const t = i / 24;
				wave.push([w * (1 - t), h - a + a * Math.sin(2 * Math.PI * t)]);
			}
			pts = [[0, 0], [w, 0], ...wave];
			break;
		}
		case "cloud": {
			pts = [];
			for (let i = 0; i < 48; i++) {
				const t = (2 * Math.PI * i) / 48;
				const r = 0.86 + 0.14 * Math.abs(Math.sin(3 * t));
				pts.push([Math.cos(t) * r, Math.sin(t) * r]);
			}
			break;
		}
		case "note": {
			const c = Math.min(24, 0.18 * Math.min(w, h));
			pts = [
				[0, 0],
				[w - c, 0],
				[w, c],
				[w, h],
				[0, h],
			];
			break;
		}
		default:
			pts = [
				[0, 0],
				[w, 0],
				[w, h],
				[0, h],
			];
	}
	const boxed = kind === "cloud" ? normalizeToBox(pts, w, h) : pts;
	return [...boxed, [boxed[0]![0], boxed[0]![1]]];
}

/** Open polylines drawn on top of the outline (cylinder rim, note fold), box-local. */
export function shapeDetails(kind: ShapeKind, w: number, h: number): Pt[][] {
	if (kind === "cylinder") {
		const ry = h * 0.12;
		return [arc(w / 2, ry, w / 2, ry, 0, Math.PI, 16)];
	}
	if (kind === "note") {
		const c = Math.min(24, 0.18 * Math.min(w, h));
		return [
			[
				[w - c, 0],
				[w - c, c],
				[w, c],
			],
		];
	}
	return [];
}

/** What Mewdraw stores inside Excalidraw `customData.mewdraw`. */
export interface MewdrawPayload {
	v: 1;
	/** Original element (style as a delta from the model defaults). */
	o?: Record<string, unknown>;
	/** Signature of the exported element; if it still matches on import, the original is restored verbatim. */
	s?: string;
	/** Synthetic group id added around a multi-element export (polygon + label, table parts). */
	g?: string;
	/** Marks an auxiliary element that belongs to the element with id `of`. */
	part?: "label" | "table" | "detail";
	of?: string;
	/** Unwrapped label text for auxiliary label elements. */
	raw?: string;
}

export function readPayload(e: ExcalidrawElement): MewdrawPayload | undefined {
	const p = e.customData?.mewdraw;
	return isObject(p) && p.v === 1 ? (p as unknown as MewdrawPayload) : undefined;
}

function r3(n: number): number {
	return Math.round(n * 1000) / 1000;
}

/**
 * Signature over everything Mewdraw maps from an Excalidraw element. Bookkeeping that Excalidraw rewrites on
 * every load or edit (version, nonce, index, updated, seed, bound-element lists) is deliberately excluded.
 */
export function elementSignature(e: ExcalidrawElement): string {
	const bind = (b: ExcalidrawElement["startBinding"]) =>
		b ? [b.elementId, r3(b.fixedPoint?.[0] ?? 0.5), r3(b.fixedPoint?.[1] ?? 0.5)] : null;
	// Labels and auxiliary parts have layout derived from their owner (and re-measured by Excalidraw), so their geometry is not signed.
	const derived = e.type === "text" && (!!e.containerId || !!readPayload(e)?.part);
	const parts = [
		e.type,
		derived ? 0 : r3(e.x),
		derived ? 0 : r3(e.y),
		derived ? 0 : r3(e.width),
		derived ? 0 : r3(e.height),
		r3(e.angle),
		e.strokeColor,
		e.backgroundColor,
		e.fillStyle,
		e.strokeWidth,
		e.strokeStyle,
		e.roughness,
		e.opacity,
		e.roundness?.type ?? null,
		e.groupIds,
		e.frameId,
		e.link,
		e.locked,
		e.text ?? null,
		e.originalText ?? null,
		e.fontSize ?? null,
		e.fontFamily ?? null,
		e.textAlign ?? null,
		e.verticalAlign ?? null,
		e.containerId ?? null,
		e.points ? e.points.map((p) => [r3(p[0]), r3(p[1])]) : null,
		e.startArrowhead ?? null,
		e.endArrowhead ?? null,
		e.elbowed ?? null,
		bind(e.startBinding),
		bind(e.endBinding),
		e.fileId ?? null,
		e.name ?? null,
	];
	return hashHex(JSON.stringify(parts));
}

/** Signature over an element plus everything exported on its behalf, so editing any part of a composite marks it as changed. */
export function compositeSignature(main: ExcalidrawElement, related: readonly ExcalidrawElement[]): string {
	const sigs = related.map((r) => `${r.id}=${elementSignature(r)}`).sort();
	return hashHex([elementSignature(main), ...sigs].join("|"));
}
