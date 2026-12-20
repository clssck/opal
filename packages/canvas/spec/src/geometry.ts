import type { Vec2 } from "@opal/canvas-model";

/**
 * Table geometry shared with the renderer. These mirror TABLE_HEADER_H / TABLE_ROW_H / TABLE_MIN_W
 * in `packages/canvas/render/src/geometry.ts`; a test asserts they stay equal, because a connector's
 * `Binding.anchor` is a fraction of the table height and must land on the row the renderer draws.
 */
export const TABLE_HEADER_H = 34;
export const TABLE_ROW_H = 26;
export const TABLE_MIN_W = 160;

export function tableHeight(columnCount: number): number {
	return TABLE_HEADER_H + Math.max(1, columnCount) * TABLE_ROW_H;
}

/** Anchor y (fraction of the table's height) of the vertical centre of column row `index`. */
export function rowAnchorY(index: number, columnCount: number): number {
	return (TABLE_HEADER_H + (index + 0.5) * TABLE_ROW_H) / tableHeight(columnCount);
}

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Spacing multipliers for the `layout.spacing` hint of a view. */
export const SPACING = { compact: 0.7, normal: 1, loose: 1.4 } as const;

/** Absolute point on a box given a fractional anchor. */
export function anchorPoint(box: Rect, anchor: Vec2): Vec2 {
	return [box.x + anchor[0] * box.w, box.y + anchor[1] * box.h];
}
