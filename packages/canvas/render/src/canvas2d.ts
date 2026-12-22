import type { StaticBackend, StaticFrame } from "./backend";
import { localTransform } from "./geometry";
import { paintOps, type Ctx2D } from "./paint";
import type { VisibleItem } from "./types";

/** Baseline static-layer backend: Canvas2D onto an `OffscreenCanvas` or `HTMLCanvasElement`. */
export class Canvas2DBackend implements StaticBackend {
	readonly name = "canvas2d";

	constructor(readonly surface: OffscreenCanvas | HTMLCanvasElement) {}

	draw(frame: StaticFrame): void {
		const { surface } = this;
		if (surface.width !== frame.width || surface.height !== frame.height) {
			surface.width = frame.width;
			surface.height = frame.height;
		}
		const ctx: Ctx2D | null = surface.getContext("2d", { alpha: false });
		if (!ctx) throw new Error("Canvas2DBackend: 2d context unavailable");

		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.fillStyle = frame.background;
		ctx.fillRect(0, 0, frame.width, frame.height);

		const k = frame.viewport.zoom * frame.dpr;
		const baseX = -frame.viewport.x * k;
		const baseY = -frame.viewport.y * k;
		if (frame.grid) drawGrid(ctx, frame, k);

		let clipId: string | null = null;
		let clipped = false;
		for (const item of frame.items) {
			const wantClip = item.clip?.id ?? null;
			if (wantClip !== clipId) {
				if (clipped) ctx.restore();
				clipped = false;
				clipId = wantClip;
				if (item.clip) {
					ctx.save();
					clipped = true;
					const [a, b, c, d, e, f] = localTransform(item.clip);
					ctx.setTransform(a * k, b * k, c * k, d * k, e * k + baseX, f * k + baseY);
					ctx.beginPath();
					ctx.rect(0, 0, item.clip.w, item.clip.h);
					ctx.clip();
				}
			}
			drawItem(ctx, item, frame, k, baseX, baseY);
		}
		if (clipped) ctx.restore();
	}

	dispose(): void {
		this.surface.width = 1;
		this.surface.height = 1;
	}
}

function drawItem(ctx: Ctx2D, item: VisibleItem, frame: StaticFrame, k: number, baseX: number, baseY: number): void {
	const { el, drawable } = item;
	const [a, b, c, d, e, f] = localTransform(el);
	ctx.setTransform(a * k, b * k, c * k, d * k, e * k + baseX, f * k + baseY);
	ctx.globalAlpha = el.style.opacity;
	if (drawable.costly && !drawable.usesImages) {
		const raster = frame.rasters.get(el.id, drawable, k, frame.env);
		if (raster) {
			ctx.drawImage(raster.canvas, raster.bounds.x, raster.bounds.y, raster.bounds.w, raster.bounds.h);
			ctx.globalAlpha = 1;
			return;
		}
	}
	paintOps(ctx, drawable, frame.env);
	ctx.globalAlpha = 1;
}

/** Light grid lines; spacing doubles until lines are at least 8 CSS pixels apart so zoomed-out views stay calm. */
function drawGrid(ctx: Ctx2D, frame: StaticFrame, k: number): void {
	let step = frame.grid!;
	while (step * frame.viewport.zoom < 8) step *= 2;
	const startX = Math.ceil(frame.viewport.x / step) * step;
	const startY = Math.ceil(frame.viewport.y / step) * step;
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.beginPath();
	for (let x = startX; (x - frame.viewport.x) * k < frame.width; x += step) {
		const sx = Math.round((x - frame.viewport.x) * k) + 0.5;
		ctx.moveTo(sx, 0);
		ctx.lineTo(sx, frame.height);
	}
	for (let y = startY; (y - frame.viewport.y) * k < frame.height; y += step) {
		const sy = Math.round((y - frame.viewport.y) * k) + 0.5;
		ctx.moveTo(0, sy);
		ctx.lineTo(frame.width, sy);
	}
	ctx.strokeStyle = "rgba(128,128,128,0.16)";
	ctx.lineWidth = Math.max(1, frame.dpr * 0.75);
	ctx.stroke();
}
