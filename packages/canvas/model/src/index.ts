import type { Element, Id, Scene, Style, Vec2 } from "./types";

export * from "./types";
export * from "./presentation";
export * from "./link";

export const DEFAULT_STYLE: Readonly<Style> = Object.freeze({
	stroke: "#1e1e1e",
	fill: "transparent",
	fillStyle: "none",
	strokeWidth: 2,
	strokeStyle: "solid",
	roughness: 1,
	radius: 0,
	opacity: 1,
	fontFamily: "hand",
	fontSize: 20,
	textColor: "#1e1e1e",
	textAlign: "center",
	verticalAlign: "middle",
});

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** 16-char random id (95 bits), URL-safe. */
export function newId(): Id {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	let id = "";
	for (const b of bytes) id += ID_ALPHABET[b % ID_ALPHABET.length];
	return id;
}

export function createScene(): Scene {
	return { kind: "mewdraw", version: 1, elements: [], assets: {}, settings: { background: "#ffffff", grid: null } };
}

/** Ids of the assets image elements show. A scene's asset table can hold more (leftovers of deleted images); only these need loading. */
export function usedAssetIds(elements: readonly Element[]): Set<Id> {
	const ids = new Set<Id>();
	for (const el of elements) if (el.type === "image") ids.add(el.assetId);
	return ids;
}

export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

/**
 * Box of an element before rotation. Linear elements (connector, freedraw) anchor (x, y) at their
 * first point, which need not be the top-left corner, so their box comes from the points.
 */
export function unrotatedBox(el: Element): Box {
	if (el.type !== "connector" && el.type !== "freedraw") return { x: el.x, y: el.y, w: el.w, h: el.h };
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const [px, py] of el.points) {
		minX = Math.min(minX, px);
		minY = Math.min(minY, py);
		maxX = Math.max(maxX, px);
		maxY = Math.max(maxY, py);
	}
	if (minX === Infinity) return { x: el.x, y: el.y, w: 0, h: 0 };
	return { x: el.x + minX, y: el.y + minY, w: maxX - minX, h: maxY - minY };
}

/** Axis-aligned bounds of an element after rotation around the center of its unrotated box. */
export function elementBounds(el: Element): Box {
	const box = unrotatedBox(el);
	if (el.angle === 0) return box;
	const cx = box.x + box.w / 2;
	const cy = box.y + box.h / 2;
	const cos = Math.abs(Math.cos(el.angle));
	const sin = Math.abs(Math.sin(el.angle));
	const w = box.w * cos + box.h * sin;
	const h = box.w * sin + box.h * cos;
	return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/** Union of bounds; null for an empty list. */
export function sceneBounds(elements: readonly Element[]): Box | null {
	if (elements.length === 0) return null;
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const el of elements) {
		const b = elementBounds(el);
		minX = Math.min(minX, b.x);
		minY = Math.min(minY, b.y);
		maxX = Math.max(maxX, b.x + b.w);
		maxY = Math.max(maxY, b.y + b.h);
	}
	return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * Re-anchor a linear element so its first point is [0, 0] and (x, y, w, h) is the
 * bounding box of its points. Takes absolute points; returns the fields to assign.
 */
export function normalizeLinear(absolute: readonly Vec2[]): {
	x: number;
	y: number;
	w: number;
	h: number;
	points: Vec2[];
} {
	const first = absolute[0];
	if (!first) throw new Error("normalizeLinear: needs at least one point");
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const [px, py] of absolute) {
		minX = Math.min(minX, px);
		minY = Math.min(minY, py);
		maxX = Math.max(maxX, px);
		maxY = Math.max(maxY, py);
	}
	const [ox, oy] = first;
	return {
		x: ox,
		y: oy,
		w: maxX - minX,
		h: maxY - minY,
		points: absolute.map(([px, py]) => [px - ox, py - oy] as const),
	};
}

/** Absolute points of a linear element (connector or freedraw). Rotation is not applied. */
export function absolutePoints(el: { x: number; y: number; points: readonly Vec2[] }): Vec2[] {
	return el.points.map(([px, py]) => [el.x + px, el.y + py] as const);
}
