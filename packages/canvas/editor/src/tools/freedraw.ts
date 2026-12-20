import type { Element, Vec2 } from "@opal/canvas-model";
import type { Editor } from "../editor";
import { inFrame } from "../actions";
import { createFreedraw } from "../ops";
import type { PointerInfo, Tool, ToolOverlay } from "../tool";

/**
 * Pencil. Uses every coalesced pointer event for smooth ink, records pen pressure when the device
 * reports it, and drops samples closer than half a screen pixel so long strokes stay light. The
 * stroke is drawn from a transient element on the overlay and committed on release; with smart
 * sketch on, the committed stroke is handed to the recognizer.
 */
export class FreedrawTool implements Tool {
	private points: Vec2[] = [];
	private pressures: number[] = [];
	private pen = false;

	constructor(private readonly ed: Editor) {}

	cursor(): string {
		return "crosshair";
	}

	pointerDown(p: PointerInfo): void {
		this.points = [[p.x, p.y]];
		this.pen = p.pointerType === "pen";
		this.pressures = this.pen ? [p.pressure] : [];
	}

	pointerMove(p: PointerInfo): void {
		if (this.points.length === 0) return;
		const min = this.ed.tol(0.5);
		for (const s of p.samples.length > 0 ? p.samples : [p]) {
			const last = this.points[this.points.length - 1]!;
			if (Math.hypot(s.x - last[0], s.y - last[1]) < min) continue;
			this.points.push([s.x, s.y]);
			if (this.pen) this.pressures.push(s.pressure);
		}
		this.ed.refreshOverlay();
	}

	pointerUp(p: PointerInfo): void {
		if (this.points.length === 0) return;
		const last = this.points[this.points.length - 1]!;
		if (last[0] !== p.x || last[1] !== p.y) {
			this.points.push([p.x, p.y]);
			if (this.pen) this.pressures.push(p.pressure);
		}
		// A tap leaves a dot: duplicate the point so the outline has extent.
		if (this.points.length === 1) {
			this.points.push([p.x + 0.01, p.y]);
			if (this.pen) this.pressures.push(p.pressure);
		}
		const ed = this.ed;
		const el = inFrame(ed.store.elements, createFreedraw(this.points, this.pressures, ed.store.state.defaults));
		this.points = [];
		this.pressures = [];
		ed.transact("Draw", () => ed.store.add([el]));
		ed.refreshOverlay();
		if (ed.store.state.smartSketch) ed.sketch.add(el.id, { shift: p.shift, mod: p.mod });
	}

	cancel(): void {
		this.points = [];
		this.pressures = [];
		this.ed.refreshOverlay();
	}

	overlay(): ToolOverlay {
		if (this.points.length === 0) return { items: [] };
		const el: Element = createFreedraw(this.points, this.pressures, this.ed.store.state.defaults);
		return { items: [], transient: [el] };
	}
}
