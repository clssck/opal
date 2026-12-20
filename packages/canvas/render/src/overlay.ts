import type { Element, Id } from "@opal/canvas-model";
import { connectorPathD, isLinear, localTransform, shapePath } from "./geometry";
import type { Ctx2D } from "./paint";
import type { OverlayItem, Viewport } from "./types";

/** Accent colour of selection chrome. */
export const ACCENT = "#5b6cff";

export interface OverlayContext {
	ctx: Ctx2D;
	/** CSS size of the overlay canvas. */
	width: number;
	height: number;
	dpr: number;
	viewport: Viewport;
	lookup(id: Id): Element | undefined;
}

/**
 * Paint interactive chrome (selection, handles, guides, marquee) in scene coordinates. Line
 * widths, dashes and handle sizes are divided by the zoom so they stay constant on screen.
 */
export function paintOverlayItems(o: OverlayContext, items: readonly OverlayItem[]): void {
	const { ctx, viewport: vp } = o;
	const k = vp.zoom;
	ctx.setTransform(o.dpr * k, 0, 0, o.dpr * k, -vp.x * k * o.dpr, -vp.y * k * o.dpr);
	const dash = (d?: readonly number[]) => ctx.setLineDash(d ? d.map((v) => v / k) : []);
	for (const it of items) {
		ctx.save();
		switch (it.kind) {
			case "rect": {
				if (it.angle) {
					ctx.translate(it.x + it.w / 2, it.y + it.h / 2);
					ctx.rotate(it.angle);
					ctx.translate(-it.w / 2, -it.h / 2);
				} else {
					ctx.translate(it.x, it.y);
				}
				if (it.fill) {
					ctx.fillStyle = it.fill;
					ctx.fillRect(0, 0, it.w, it.h);
				}
				if (it.stroke) {
					ctx.strokeStyle = it.stroke;
					ctx.lineWidth = (it.width ?? 1) / k;
					dash(it.dash);
					ctx.strokeRect(0, 0, it.w, it.h);
				}
				break;
			}
			case "polyline": {
				ctx.beginPath();
				it.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
				if (it.closed) ctx.closePath();
				if (it.fill) {
					ctx.fillStyle = it.fill;
					ctx.fill();
				}
				if (it.stroke) {
					ctx.strokeStyle = it.stroke;
					ctx.lineWidth = (it.width ?? 1) / k;
					dash(it.dash);
					ctx.stroke();
				}
				break;
			}
			case "line": {
				ctx.strokeStyle = it.stroke ?? ACCENT;
				ctx.lineWidth = (it.width ?? 1) / k;
				dash(it.dash);
				ctx.beginPath();
				ctx.moveTo(it.x1, it.y1);
				ctx.lineTo(it.x2, it.y2);
				ctx.stroke();
				break;
			}
			case "handle": {
				const s = (it.size ?? 9) / k;
				ctx.fillStyle = it.fill ?? "#ffffff";
				ctx.strokeStyle = it.stroke ?? ACCENT;
				ctx.lineWidth = 1.5 / k;
				ctx.beginPath();
				if (it.shape === "circle") ctx.arc(it.x, it.y, s / 2, 0, Math.PI * 2);
				else ctx.roundRect(it.x - s / 2, it.y - s / 2, s, s, 2 / k);
				ctx.fill();
				ctx.stroke();
				break;
			}
			case "outline": {
				const el = o.lookup(it.id);
				if (!el) break;
				const [a, b, c, d, e, f] = localTransform(el);
				ctx.transform(a, b, c, d, e, f);
				ctx.strokeStyle = it.stroke ?? ACCENT;
				ctx.lineWidth = (it.width ?? 3) / k;
				ctx.lineJoin = "round";
				const pad = (it.pad ?? 0) / k;
				if (el.type === "connector") {
					ctx.stroke(new Path2D(connectorPathD(el.points, el.routing, el.style.radius)));
				} else if (el.type === "shape") {
					ctx.stroke(new Path2D(shapePath(el.shape, el.w, el.h, el.style.radius)));
				} else if (!isLinear(el)) {
					ctx.strokeRect(-pad, -pad, el.w + pad * 2, el.h + pad * 2);
				}
				break;
			}
			case "label": {
				ctx.setTransform(o.dpr, 0, 0, o.dpr, 0, 0);
				const sx = (it.x - vp.x) * k;
				const sy = (it.y - vp.y) * k;
				ctx.font = "11px system-ui, sans-serif";
				const w = ctx.measureText(it.text).width + 10;
				ctx.fillStyle = it.bg ?? "rgba(20,22,30,0.86)";
				ctx.beginPath();
				ctx.roundRect(sx - w / 2, sy, w, 20, 5);
				ctx.fill();
				ctx.fillStyle = it.color ?? "#ffffff";
				ctx.textAlign = "center";
				ctx.textBaseline = "middle";
				ctx.fillText(it.text, sx, sy + 10);
				break;
			}
		}
		ctx.restore();
	}
}
