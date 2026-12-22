import type { Id } from "@opal/canvas-model";
import { topElementAt, type OverlayItem } from "@opal/canvas-render";
import { deleteElements } from "../actions";
import type { Editor } from "../editor";
import type { PointerInfo, Tool, ToolOverlay } from "../tool";

/** Pan tool: the editor itself handles the drag; this only supplies the cursor. */
export class HandTool implements Tool {
	cursor(): string {
		return "grab";
	}

	pointerDown(): void {}

	pointerMove(): void {}

	pointerUp(): void {}

	cancel(): void {}

	overlay(): ToolOverlay {
		return { items: [] };
	}
}

/**
 * Click or drag to place text. The editor opens on release, not press, because the browser moves
 * focus to the canvas after `pointerdown` and would immediately close a textarea opened there.
 */
export class TextTool implements Tool {
	constructor(private readonly ed: Editor) {}

	cursor(): string {
		return "text";
	}

	pointerDown(): void {}

	pointerMove(): void {}

	pointerUp(p: PointerInfo): void {
		const ed = this.ed;
		const hit = topElementAt(ed.store.elements, p.x, p.y, ed.tol(6));
		if (hit && (hit.type === "text" || hit.type === "shape" || hit.type === "connector" || hit.type === "image")) {
			ed.select([hit.id]);
			ed.editElement(hit.id, [p.x, p.y]);
			return;
		}
		ed.editNewText(p.x, p.y);
	}

	cancel(): void {}

	overlay(): ToolOverlay {
		return { items: [] };
	}
}

/** Drag across elements to mark them; they are deleted together, as one undo step, on release. */
export class EraserTool implements Tool {
	private marked = new Set<Id>();
	private active = false;
	private last: [number, number] | null = null;

	constructor(private readonly ed: Editor) {}

	cursor(): string {
		return "crosshair";
	}

	pointerDown(p: PointerInfo): void {
		this.active = true;
		this.marked = new Set();
		this.last = null;
		this.sweep(p.x, p.y);
	}

	pointerMove(p: PointerInfo): void {
		if (this.active) this.sweep(p.x, p.y);
	}

	/** Mark everything along the segment from the previous sample to (x, y). */
	private sweep(x: number, y: number): void {
		const from = this.last ?? [x, y];
		const steps = Math.max(1, Math.ceil(Math.hypot(x - from[0], y - from[1]) / this.ed.tol(4)));
		for (let i = 1; i <= steps; i++) {
			const t = i / steps;
			const el = topElementAt(
				this.ed.store.elements,
				from[0] + (x - from[0]) * t,
				from[1] + (y - from[1]) * t,
				this.ed.tol(5),
			);
			if (el) for (const id of this.ed.targetsFor(el)) this.marked.add(id);
		}
		this.last = [x, y];
		this.ed.refreshOverlay();
	}

	pointerUp(): void {
		if (!this.active) return;
		const ids = this.marked;
		this.active = false;
		this.marked = new Set();
		this.ed.transact("Erase", () => {
			this.ed.store.setElements(deleteElements(this.ed.store.elements, ids));
		});
		this.ed.refreshOverlay();
	}

	cancel(): void {
		this.active = false;
		this.marked = new Set();
		this.ed.refreshOverlay();
	}

	overlay(): ToolOverlay {
		const items: OverlayItem[] = [...this.marked].map((id) => ({
			kind: "outline",
			id,
			stroke: "rgba(240,60,80,0.85)",
			width: 3,
		}));
		return { items };
	}
}
