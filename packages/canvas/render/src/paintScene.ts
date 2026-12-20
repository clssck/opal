import type { Element, Id, Scene } from "@opal/canvas-model";
import { applyLocalTransform, paintOps, type Ctx2D, type PaintEnv } from "./paint";
import type { Drawable } from "./types";

export type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

/**
 * Paint `elements` back to front with `base` as the scene-to-canvas transform. Elements that sit in a frame are
 * clipped to it, exactly as on the canvas. `alphaOf` multiplies an element's own opacity (slide step fades).
 * Shared by PNG export and present mode so a slide looks the same on screen and in the exported file.
 */
export function paintSceneElements(
	ctx: Ctx2D,
	scene: Scene,
	elements: readonly Element[],
	drawableOf: (el: Element) => Drawable,
	base: Matrix,
	env: PaintEnv,
	alphaOf?: (el: Element) => number,
): void {
	const byId = new Map<Id, Element>(scene.elements.map((e) => [e.id, e]));
	for (const el of elements) {
		const factor = alphaOf ? alphaOf(el) : 1;
		if (factor <= 0) continue;
		ctx.save();
		ctx.setTransform(...base);
		const frame = el.frameId ? byId.get(el.frameId) : undefined;
		if (frame?.type === "frame") {
			applyLocalTransform(ctx, frame);
			ctx.beginPath();
			ctx.rect(0, 0, frame.w, frame.h);
			ctx.clip();
			ctx.setTransform(...base);
		}
		applyLocalTransform(ctx, el);
		ctx.globalAlpha = el.style.opacity * factor;
		paintOps(ctx, drawableOf(el), env);
		ctx.restore();
	}
}
