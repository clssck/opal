import { elementBounds, type Box, type Element, type FrameElement, type Id, type ShapeKind } from "@opal/canvas-model";
import type { Pt } from "@opal/canvas-render";
import { inFrame } from "../actions";
import type { Editor } from "../editor";
import { NOTE_SIZE } from "../notes";
import { createFrame, createNote, createShape, createTable } from "../ops";
import type { PointerInfo, Tool, ToolOverlay } from "../tool";

const CLICK_PX = 4;
const DEFAULT_W = 120;
const DEFAULT_H = 80;

export type BoxKind = { type: "shape"; shape: ShapeKind } | { type: "frame" };

/**
 * Drag-a-box tool for shapes and frames. Shift makes the box square, Alt grows it from the centre,
 * and a plain click drops a default-sized one centred on the pointer.
 */
export class BoxTool implements Tool {
	private start: Pt | null = null;
	private end: Pt | null = null;
	private shift = false;
	private alt = false;
	private downScreen: Pt = [0, 0];

	constructor(
		private readonly ed: Editor,
		private readonly kind: BoxKind,
	) {}

	cursor(): string {
		return "crosshair";
	}

	pointerDown(p: PointerInfo): void {
		const s = this.ed.snapPointTo([p.x, p.y], new Set(), p.mod);
		this.start = s.point;
		this.end = s.point;
		this.downScreen = [p.sx, p.sy];
		this.shift = p.shift;
		this.alt = p.alt;
		this.ed.setGuides(s.guides);
	}

	pointerMove(p: PointerInfo): void {
		if (!this.start) return;
		const s = this.ed.snapPointTo([p.x, p.y], new Set(), p.mod);
		this.end = s.point;
		this.shift = p.shift;
		this.alt = p.alt;
		this.ed.setGuides(s.guides);
		this.ed.refreshOverlay();
	}

	pointerUp(p: PointerInfo): void {
		const start = this.start;
		if (!start) return;
		const click = Math.hypot(p.sx - this.downScreen[0], p.sy - this.downScreen[1]) < CLICK_PX;
		const w = this.isNote ? NOTE_SIZE : DEFAULT_W;
		const h = this.isNote ? NOTE_SIZE : DEFAULT_H;
		const box = click ? { x: start[0] - w / 2, y: start[1] - h / 2, w, h } : this.box();
		this.reset();
		if (box.w < 4 || box.h < 4) return;
		this.commit(box);
	}

	/** The box between the anchor and the pointer after applying shift (square) and alt (from centre). */
	private box(): Box {
		const [sx, sy] = this.start!;
		const [ex, ey] = this.end!;
		let dx = ex - sx;
		let dy = ey - sy;
		if (this.shift) {
			const m = Math.max(Math.abs(dx), Math.abs(dy));
			dx = Math.sign(dx || 1) * m;
			dy = Math.sign(dy || 1) * m;
		}
		if (this.alt) return { x: sx - Math.abs(dx), y: sy - Math.abs(dy), w: Math.abs(dx) * 2, h: Math.abs(dy) * 2 };
		return { x: Math.min(sx, sx + dx), y: Math.min(sy, sy + dy), w: Math.abs(dx), h: Math.abs(dy) };
	}

	private get isNote(): boolean {
		return this.kind.type === "shape" && this.kind.shape === "note";
	}

	private make(box: Box): Element {
		const d = this.ed.store.state.defaults;
		if (this.kind.type === "frame") return createFrame(box, d);
		return this.isNote ? createNote(box, d) : createShape(this.kind.shape, box, d);
	}

	private commit(box: Box): void {
		const ed = this.ed;
		const el = this.make(box);
		ed.transact(this.kind.type === "frame" ? "Add frame" : this.isNote ? "Add note" : "Add shape", () => {
			if (el.type === "frame") {
				// Everything the new frame fully contains moves into it.
				const patches = new Map<Id, Partial<Element>>();
				for (const other of ed.store.elements) {
					if (other.type === "frame" || other.frameId) continue;
					const b = elementBounds(other);
					if (b.x >= el.x && b.y >= el.y && b.x + b.w <= el.x + el.w && b.y + b.h <= el.y + el.h)
						patches.set(other.id, { frameId: el.id });
				}
				ed.store.add([el]);
				ed.applyPatches(patches, false);
			} else {
				ed.store.add([el]);
				ed.reassignFramesFor(new Set([el.id]));
			}
			ed.select([el.id]);
		});
		ed.finishTool();
		// A fresh note is for typing: it opens its text editor straight away.
		if (this.isNote) ed.editElement(el.id);
	}

	private reset(): void {
		this.start = null;
		this.end = null;
		this.ed.setGuides([]);
		this.ed.refreshOverlay();
	}

	cancel(): void {
		if (this.start) this.reset();
	}

	overlay(): ToolOverlay {
		if (!this.start || !this.end) return { items: [] };
		const box = this.box();
		if (box.w < 1 && box.h < 1) return { items: [] };
		return { items: [], transient: [this.make(box)] };
	}
}

/** Click-to-place tool for ERD tables. */
export class TableTool implements Tool {
	constructor(private readonly ed: Editor) {}

	cursor(): string {
		return "crosshair";
	}

	pointerDown(): void {}

	pointerMove(): void {}

	pointerUp(p: PointerInfo): void {
		const ed = this.ed;
		const el = inFrame(
			ed.store.elements,
			createTable(
				p.x - 100,
				p.y - 20,
				"table",
				[
					{ name: "id", dataType: "int", key: "pk" },
					{ name: "name", dataType: "text" },
				],
				ed.store.state.defaults,
			),
		);
		ed.transact("Add table", () => {
			ed.store.add([el]);
			ed.select([el.id]);
		});
		ed.finishTool();
	}

	cancel(): void {}

	overlay(): ToolOverlay {
		return { items: [] };
	}
}

export type { FrameElement };
