import {
	newId,
	normalizeLinear,
	type Asset,
	type Box,
	type ConnectorElement,
	type Element,
	type ElementBase,
	type FrameElement,
	type FreedrawElement,
	type Id,
	type ImageElement,
	type ShapeElement,
	type ShapeKind,
	type Style,
	type TableColumn,
	type TableElement,
	type TextElement,
	type Vec2,
} from "@opal/canvas-model";
import { layoutText, tableHeight, TABLE_MIN_W } from "@opal/canvas-render";
import { noteStyle } from "./notes";
import type { Defaults } from "./store";

/** Element factories and small pure helpers shared by tools and actions. */

function base(box: Box, style: Style): ElementBase {
	return {
		id: newId(),
		x: box.x,
		y: box.y,
		w: box.w,
		h: box.h,
		angle: 0,
		style: { ...style },
		groupIds: [],
		locked: false,
		version: 1,
	};
}

export function createShape(kind: ShapeKind, box: Box, d: Defaults): ShapeElement {
	return { ...base(box, d.style), type: "shape", shape: kind };
}

/** A sticky note: a `note` shape with the paper style of the current note colour. */
export function createNote(box: Box, d: Defaults): ShapeElement {
	return { ...base(box, noteStyle(d.style, d.noteColor)), type: "shape", shape: "note" };
}

/** Size of a text element's box for `text` in `style`; wraps when `wrapWidth` is given. */
export function fitText(text: string, style: Style, wrapWidth?: number): { w: number; h: number } {
	const l = layoutText(text || " ", { family: style.fontFamily, size: style.fontSize, wrapWidth });
	return { w: Math.ceil(wrapWidth ?? l.width) + 2, h: Math.ceil(l.height) };
}

export function createText(x: number, y: number, text: string, d: Defaults): TextElement {
	const style: Style = { ...d.style, textAlign: "left", verticalAlign: "top", fill: "transparent", fillStyle: "none" };
	const { w, h } = fitText(text, style);
	return { ...base({ x, y, w, h }, style), type: "text", text, autoSize: true };
}

export function createFrame(box: Box, d: Defaults, name = "Frame"): FrameElement {
	const style: Style = {
		...d.style,
		stroke: "#8b93a1",
		fill: "transparent",
		fillStyle: "none",
		strokeWidth: 1.5,
		roughness: 0,
		strokeStyle: "solid",
		opacity: 1,
	};
	return { ...base(box, style), type: "frame", name };
}

export function createConnector(
	absolute: readonly Vec2[],
	d: Defaults,
	over: Partial<Pick<ConnectorElement, "routing" | "startHead" | "endHead">> = {},
): ConnectorElement {
	const routing = over.routing ?? d.routing;
	const n = normalizeLinear(absolute);
	const style: Style = {
		...d.style,
		fill: "transparent",
		fillStyle: "none",
		radius: routing === "elbow" ? Math.max(d.style.radius, 10) : d.style.radius,
	};
	return {
		...base({ x: n.x, y: n.y, w: n.w, h: n.h }, style),
		type: "connector",
		points: n.points,
		routing,
		startHead: over.startHead ?? d.startHead,
		endHead: over.endHead ?? d.endHead,
	};
}

export function createFreedraw(absolute: readonly Vec2[], pressures: number[], d: Defaults): FreedrawElement {
	const n = normalizeLinear(absolute);
	const style: Style = { ...d.style, fill: "transparent", fillStyle: "none" };
	return { ...base({ x: n.x, y: n.y, w: n.w, h: n.h }, style), type: "freedraw", points: n.points, pressures };
}

export function createImage(asset: Asset, box: Box, d: Defaults, label?: string): ImageElement {
	const el: ImageElement = {
		...base(box, { ...d.style, fill: "transparent", fillStyle: "none" }),
		type: "image",
		assetId: asset.id,
	};
	return label ? { ...el, label: { text: label } } : el;
}

export function createTable(
	x: number,
	y: number,
	name: string,
	columns: TableColumn[],
	d: Defaults,
	w = TABLE_MIN_W + 40,
): TableElement {
	const style: Style = {
		...d.style,
		fontFamily: "sans",
		fontSize: 14,
		fill: "#ffffff",
		fillStyle: "solid",
		textAlign: "left",
	};
	return { ...base({ x, y, w, h: tableHeight(columns.length) }, style), type: "table", name, columns };
}

/** Patch that moves an element by (dx, dy); linear elements keep their points relative to (x, y). */
export function translatePatch(el: Element, dx: number, dy: number): Partial<Element> {
	return { x: el.x + dx, y: el.y + dy };
}

/** All elements that belong with `el` when it is clicked: its outermost group, otherwise itself. */
export function selectionTargets(elements: readonly Element[], el: Element): Id[] {
	const outer = el.groupIds[el.groupIds.length - 1];
	if (!outer) return [el.id];
	return elements.filter((e) => e.groupIds[e.groupIds.length - 1] === outer).map((e) => e.id);
}

/** `ids` plus every child of any selected frame. */
export function withFrameChildren(elements: readonly Element[], ids: ReadonlySet<Id>): Set<Id> {
	const out = new Set(ids);
	for (const e of elements) if (e.frameId && ids.has(e.frameId)) out.add(e.id);
	return out;
}

export function nearlyEqual(a: number, b: number, eps = 1e-6): boolean {
	return Math.abs(a - b) <= eps;
}
