import type { Box } from "@opal/canvas-model";
import type { Pt, Viewport } from "@opal/canvas-render";

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 8;

export function clampZoom(z: number): number {
	return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

export function screenToScene(vp: Viewport, sx: number, sy: number): Pt {
	return [vp.x + sx / vp.zoom, vp.y + sy / vp.zoom];
}

export function sceneToScreen(vp: Viewport, x: number, y: number): Pt {
	return [(x - vp.x) * vp.zoom, (y - vp.y) * vp.zoom];
}

/** Zoom by `factor` keeping the scene point under screen position (sx, sy) fixed. */
export function zoomAt(vp: Viewport, sx: number, sy: number, factor: number): Viewport {
	const zoom = clampZoom(vp.zoom * factor);
	const [px, py] = screenToScene(vp, sx, sy);
	return { zoom, x: px - sx / zoom, y: py - sy / zoom };
}

export function panBy(vp: Viewport, dsx: number, dsy: number): Viewport {
	return { zoom: vp.zoom, x: vp.x - dsx / vp.zoom, y: vp.y - dsy / vp.zoom };
}

/** Viewport showing `box` centred with `padding` screen pixels around it; zoom is capped at `maxZoom`. */
export function fitBox(box: Box, width: number, height: number, padding = 48, maxZoom = 2): Viewport {
	const zoom = clampZoom(
		Math.min(maxZoom, (width - padding * 2) / Math.max(1, box.w), (height - padding * 2) / Math.max(1, box.h)),
	);
	return { zoom, x: box.x + box.w / 2 - width / 2 / zoom, y: box.y + box.h / 2 - height / 2 / zoom };
}

/** Visible scene rectangle of a viewport. */
export function visibleBox(vp: Viewport, width: number, height: number): Box {
	return { x: vp.x, y: vp.y, w: width / vp.zoom, h: height / vp.zoom };
}
