import type { Element } from "@opal/canvas-model";
import { isLinear, localTransform } from "./geometry";
import { textInk } from "./palette";
import { baselineY, fontString } from "./text";
import { BACKGROUND, type Drawable, type PathOp, type TextOp } from "./types";

/** Canvas 2D painting of drawables. Works on both `CanvasRenderingContext2D` and the offscreen variant. */
export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface ImageSource {
	/** `px`: the long side, in device pixels, the image is about to be drawn at; the source may decode (again) at that size. */
	get(assetId: string, px?: number): CanvasImageSource | undefined;
}

export interface PaintEnv {
	/** Scene background, substituted for `BACKGROUND` fills. Already in display colours. */
	background: string;
	images: ImageSource;
	/** Maps authored colours to display colours (the dim canvas); absent paints them as authored. */
	color?: (color: string) => string;
}

function path2d(op: PathOp): Path2D {
	return (op.path2d ??= new Path2D(op.d));
}

function paintText(ctx: Ctx2D, op: TextOp, color: string): void {
	ctx.font = fontString(op.family, op.size, op.weight);
	ctx.fillStyle = color;
	ctx.textBaseline = "alphabetic";
	ctx.textAlign = op.align;
	const x = op.align === "left" ? op.x : op.align === "right" ? op.x + op.w : op.x + op.w / 2;
	for (let i = 0; i < op.lines.length; i++) {
		const line = op.lines[i]!;
		if (line !== "") ctx.fillText(line, x, baselineY(op.y + i * op.lineHeight, op.size));
	}
}

/** Paint a drawable's ops. The context transform must already map element-local space to the target. */
export function paintOps(ctx: Ctx2D, drawable: Drawable, env: PaintEnv): void {
	const color = env.color;
	for (const op of drawable.ops) {
		if (op.kind === "path") {
			const p = path2d(op);
			if (op.fill) {
				ctx.fillStyle = op.fill === BACKGROUND ? env.background : color ? color(op.fill) : op.fill;
				ctx.fill(p);
			}
			if (op.stroke && op.width) {
				ctx.strokeStyle = color ? color(op.stroke) : op.stroke;
				ctx.lineWidth = op.width;
				ctx.lineCap = op.cap ?? "round";
				ctx.lineJoin = "round";
				ctx.setLineDash(op.dash ?? []);
				ctx.stroke(p);
			}
		} else if (op.kind === "text") {
			paintText(ctx, op, textInk(color, op.color, op.on));
		} else {
			const { a, b } = ctx.getTransform();
			const img = env.images.get(op.assetId, Math.max(op.w, op.h) * Math.hypot(a, b));
			if (img) {
				ctx.drawImage(img, op.x, op.y, op.w, op.h);
			} else {
				ctx.strokeStyle = "#9ca3af";
				ctx.lineWidth = 1;
				ctx.setLineDash([4, 3]);
				ctx.strokeRect(op.x, op.y, op.w, op.h);
			}
		}
	}
	ctx.setLineDash([]);
}

/** Apply the element-local to scene transform on top of the current context transform. */
export function applyLocalTransform(ctx: Ctx2D, el: Element): void {
	const [a, b, c, d, e, f] = localTransform(el);
	ctx.transform(a, b, c, d, e, f);
}

/** Paint one element directly (no raster cache) at the current scene transform. */
export function paintElement(ctx: Ctx2D, el: Element, drawable: Drawable, env: PaintEnv): void {
	ctx.save();
	applyLocalTransform(ctx, el);
	ctx.globalAlpha = el.style.opacity;
	paintOps(ctx, drawable, env);
	ctx.restore();
}

/**
 * A cheap stand-in for an element whose drawable is not available yet: its box (ellipse and diamond for those shapes, the
 * polyline for connectors and strokes) in the element's stroke colour, clean and without labels. Used by the overlay for
 * the one case with nothing else on screen, a shape being drawn while the drawing code is still loading. The context
 * transform must already map scene space to the target; the element's own transform is applied here.
 */
export function paintOutline(ctx: Ctx2D, el: Element, env: PaintEnv): void {
	const style = el.style;
	const ink = style.stroke === "transparent" ? style.fill : style.stroke;
	ctx.save();
	applyLocalTransform(ctx, el);
	ctx.globalAlpha = style.opacity;
	ctx.strokeStyle = env.color ? env.color(ink) : ink;
	ctx.lineWidth = Math.max(1, style.strokeWidth);
	ctx.lineJoin = "round";
	ctx.lineCap = "round";
	ctx.beginPath();
	if (isLinear(el)) {
		el.points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
	} else if (el.type === "shape" && el.shape === "ellipse") {
		ctx.ellipse(el.w / 2, el.h / 2, Math.abs(el.w) / 2, Math.abs(el.h) / 2, 0, 0, Math.PI * 2);
	} else if (el.type === "shape" && el.shape === "diamond") {
		ctx.moveTo(el.w / 2, 0);
		ctx.lineTo(el.w, el.h / 2);
		ctx.lineTo(el.w / 2, el.h);
		ctx.lineTo(0, el.h / 2);
		ctx.closePath();
	} else {
		ctx.rect(0, 0, el.w, el.h);
	}
	ctx.stroke();
	ctx.restore();
}
