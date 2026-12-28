import type { Element, FontFamily, FrameElement, Id, TextAlign } from "@opal/canvas-model";

/**
 * Camera. `x`/`y` are the scene coordinates shown at the surface's top-left corner and `zoom` is
 * CSS pixels per scene unit: screen = (scene - [x, y]) * zoom.
 */
export interface Viewport {
	x: number;
	y: number;
	zoom: number;
}

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/**
 * Colour sentinel resolved to the scene background at draw time. Used for knock-outs (connector
 * labels, crow's-foot rings, outlined arrow heads) so they work on any background.
 */
export const BACKGROUND = "@bg";

export interface PathOp {
	kind: "path";
	/** SVG path data in element-local coordinates. */
	d: string;
	fill?: string;
	stroke?: string;
	width?: number;
	dash?: readonly number[];
	cap?: "round" | "butt";
	/** Cached by canvas backends; never serialized. */
	path2d?: Path2D;
}

export interface TextOp {
	kind: "text";
	lines: readonly string[];
	/** Left edge of the layout box and top of the first line, element-local. */
	x: number;
	y: number;
	/** Width of the layout box; alignment happens inside it. */
	w: number;
	align: TextAlign;
	family: FontFamily;
	size: number;
	weight: 400 | 700;
	/** Line box height in scene units. */
	lineHeight: number;
	color: string;
	/** Authored colour of the solid fill behind the text, if any; themes keep the text readable on it. */
	on?: string;
}

export interface ImageOp {
	kind: "image";
	assetId: Id;
	x: number;
	y: number;
	w: number;
	h: number;
}

export type DrawOp = PathOp | TextOp | ImageOp;

/**
 * Backend-neutral drawing recipe for one element in element-local coordinates (origin at the
 * element's x/y; see `localTransform`). Both the canvas painter and the SVG exporter consume it,
 * which is what keeps exports looking like the canvas.
 */
export interface Drawable {
	ops: DrawOp[];
	/** Local area covered by the ops, including stroke width and sketch wobble. */
	bounds: Rect;
	/** True when an op draws an image; such drawables are not rasterised into the element cache. */
	usesImages: boolean;
	/** Rough.js output or freedraw outlines: costly to stroke each frame, so worth a raster cache. */
	costly: boolean;
}

/** One element ready for the static layer. */
export interface VisibleItem {
	el: Element;
	drawable: Drawable;
	/** Frame whose box clips this element, when it is a frame child. */
	clip?: FrameElement;
}

/** Primitives the editor draws on the interactive overlay, in scene coordinates. */
export type OverlayItem =
	| {
			kind: "rect";
			x: number;
			y: number;
			w: number;
			h: number;
			angle?: number;
			stroke?: string;
			fill?: string;
			dash?: readonly number[];
			width?: number;
	  }
	| {
			kind: "polyline";
			points: readonly (readonly [number, number])[];
			closed?: boolean;
			stroke?: string;
			fill?: string;
			dash?: readonly number[];
			width?: number;
	  }
	| { kind: "handle"; x: number; y: number; shape: "square" | "circle"; size?: number; stroke?: string; fill?: string }
	| {
			kind: "line";
			x1: number;
			y1: number;
			x2: number;
			y2: number;
			stroke?: string;
			dash?: readonly number[];
			width?: number;
	  }
	/** Outline of an element, e.g. the binding highlight or hover. */
	| { kind: "outline"; id: Id; stroke?: string; width?: number; pad?: number }
	| { kind: "label"; x: number; y: number; text: string; color?: string; bg?: string };

export type { FontFamily };
