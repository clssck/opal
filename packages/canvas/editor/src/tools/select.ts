import {
	absolutePoints,
	normalizeLinear,
	sceneBounds,
	type ConnectorElement,
	type Element,
	type Id,
} from "@opal/canvas-model";
import { ACCENT, dist, elementsInBox, topElementAt, type OverlayItem, type Pt } from "@opal/canvas-render";
import { findBindTarget, makeBinding, routeConnector, type BindTarget } from "../binding";
import { cloneElements } from "../clipboard";
import type { Editor } from "../editor";
import type { Snapshot } from "../history";
import { withFrameChildren } from "../ops";
import { QuickConnect } from "../quickconnect";
import type { Tool, ToolOverlay, PointerInfo } from "../tool";
import {
	HANDLES,
	applyFrameChange,
	frameCenter,
	frameCorners,
	frameOf,
	handleCursor,
	handlePoint,
	hitHandle,
	resizeFrame,
	rotateElements,
	rotateHandlePoint,
	type Frame,
	type Handle,
} from "../transform";

type Mode = "idle" | "pending" | "move" | "marquee" | "resize" | "rotate" | "endpoint" | "quick";

const DRAG_START_PX = 3;
const ROTATE_STEP = Math.PI / 12;

/**
 * Selection, move, resize, rotate, marquee, alt-drag duplicate and connector endpoint editing.
 * Everything that changes elements during a drag goes through `Editor.applyPatches`, which also
 * re-routes bound connectors, and marks the changing elements live so the renderer draws them on
 * the overlay instead of waiting for the static layer.
 */
export class SelectTool implements Tool {
	private mode: Mode = "idle";
	private down!: PointerInfo;
	private before: Snapshot | null = null;
	private hit: Element | null = null;
	private wasSelected = false;
	private orig = new Map<Id, Element>();
	private moveIds = new Set<Id>();
	private startBox: { x: number; y: number; w: number; h: number } | null = null;
	private handle: Handle | "rotate" | null = null;
	private frame0: Frame | null = null;
	private endpoint: { id: Id; which: "start" | "end" } | null = null;
	private marquee: { x: number; y: number; w: number; h: number } | null = null;
	private marqueeBase = new Set<Id>();
	private hoverEl: Element | null = null;
	private bindHover: BindTarget | null = null;
	private cursorName = "default";
	private duplicating = false;

	private readonly quick: QuickConnect;

	constructor(private readonly ed: Editor) {
		this.quick = new QuickConnect(ed);
	}

	cursor(): string {
		return this.cursorName;
	}

	// ------------------------------------------------------------------------------ pointer down

	pointerDown(p: PointerInfo): void {
		this.down = p;
		if (!p.shift && this.quick.press(p)) {
			this.mode = "quick";
			return;
		}
		const ed = this.ed;
		const sel = ed.selected();
		const unlocked = sel.length > 0 && sel.every((e) => !e.locked);
		const pt: Pt = [p.x, p.y];

		// Connector endpoints first: they sit on top of everything else.
		const only = sel.length === 1 ? sel[0] : undefined;
		if (unlocked && only?.type === "connector") {
			const c = only;
			const abs = absolutePoints(c);
			const tol = ed.tol(10);
			const which = dist(pt, abs[0]!) <= tol ? "start" : dist(pt, abs[abs.length - 1]!) <= tol ? "end" : null;
			if (which) {
				this.begin("endpoint", [c]);
				this.endpoint = { id: c.id, which };
				return;
			}
		}

		const frame = unlocked ? frameOf(sel) : null;
		if (frame && !(sel.length === 1 && sel[0]!.type === "connector")) {
			const h = hitHandle(frame, pt, ed.tol(8), ed.tol(26));
			if (h) {
				this.begin(h === "rotate" ? "rotate" : "resize", sel);
				this.handle = h;
				this.frame0 = frame;
				return;
			}
		}

		const el = topElementAt(ed.store.elements, p.x, p.y, ed.tol(6));
		if (el) {
			const targets = ed.targetsFor(el);
			const inSel = ed.store.state.selection.has(el.id);
			if (p.shift) {
				const next = new Set(ed.store.state.selection);
				if (inSel) for (const id of targets) next.delete(id);
				else for (const id of targets) next.add(id);
				ed.select(next);
			} else if (!inSel) {
				ed.select(targets);
			}
			this.hit = el;
			this.wasSelected = inSel;
			this.mode = "pending";
			return;
		}

		this.marqueeBase = p.shift ? new Set(ed.store.state.selection) : new Set();
		if (!p.shift) ed.select([]);
		this.marquee = { x: p.x, y: p.y, w: 0, h: 0 };
		this.mode = "marquee";
	}

	/** Take the history snapshot and remember the elements the gesture will change. */
	private begin(mode: Mode, els: readonly Element[]): void {
		this.mode = mode;
		this.before = this.ed.history.snapshot();
		this.orig = new Map(els.map((e) => [e.id, e]));
	}

	// ------------------------------------------------------------------------------ pointer move

	pointerMove(p: PointerInfo): void {
		switch (this.mode) {
			case "pending": {
				if (Math.hypot(p.sx - this.down.sx, p.sy - this.down.sy) < DRAG_START_PX) return;
				this.startMove(p);
				this.updateMove(p);
				return;
			}
			case "move":
				this.updateMove(p);
				return;
			case "marquee":
				this.updateMarquee(p);
				return;
			case "resize":
				this.updateResize(p);
				return;
			case "rotate":
				this.updateRotate(p);
				return;
			case "endpoint":
				this.updateEndpoint(p);
				return;
			case "quick":
				this.quick.move(p);
				return;
			default:
		}
	}

	private startMove(p: PointerInfo): void {
		const ed = this.ed;
		this.before = ed.history.snapshot();
		let selection = ed.store.state.selection;
		const all = withFrameChildren(ed.store.elements, selection);
		this.duplicating = p.alt;
		if (p.alt) {
			const src = ed.store.elements.filter((e) => all.has(e.id));
			const copies = cloneElements(src, 0, 0);
			ed.store.add(copies);
			selection = new Set(copies.filter((_, i) => selection.has(src[i]!.id)).map((c) => c.id));
			ed.select(selection);
		}
		this.moveIds = withFrameChildren(ed.store.elements, selection);
		const els = ed.store.elements.filter((e) => this.moveIds.has(e.id));

		// A connector dragged away from shapes that stay behind lets go of them.
		const unbind = new Map<Id, Partial<Element>>();
		for (const e of els) {
			if (e.type !== "connector") continue;
			const cut = (e.start && !this.moveIds.has(e.start.elementId)) || (e.end && !this.moveIds.has(e.end.elementId));
			if (cut) {
				unbind.set(e.id, {
					start: e.start && this.moveIds.has(e.start.elementId) ? e.start : undefined,
					end: e.end && this.moveIds.has(e.end.elementId) ? e.end : undefined,
				});
			}
		}
		if (unbind.size > 0) ed.applyPatches(unbind, false);
		this.orig = new Map(ed.store.elements.filter((e) => this.moveIds.has(e.id)).map((e) => [e.id, e]));
		this.startBox = sceneBounds([...this.orig.values()]);
		this.mode = "move";
		ed.setLive(this.moveIds);
		this.cursorName = "move";
		ed.setCursor("move");
	}

	private updateMove(p: PointerInfo): void {
		const ed = this.ed;
		const box = this.startBox;
		if (!box) return;
		let dx = p.x - this.down.x;
		let dy = p.y - this.down.y;
		if (p.shift) {
			if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
			else dx = 0;
		}
		const snap = ed.snapMove({ x: box.x + dx, y: box.y + dy, w: box.w, h: box.h }, this.moveIds, p.mod);
		if (!p.shift || Math.abs(dx) > 0) dx += snap.dx;
		if (!p.shift || Math.abs(dy) > 0) dy += snap.dy;
		ed.setGuides(snap.guides);
		const patches = new Map<Id, Partial<Element>>();
		for (const o of this.orig.values()) patches.set(o.id, { x: o.x + dx, y: o.y + dy });
		const touched = ed.applyPatches(patches);
		ed.setLive(touched);
		ed.refreshOverlay();
	}

	private updateMarquee(p: PointerInfo): void {
		const m = this.marquee!;
		m.w = p.x - m.x;
		m.h = p.y - m.y;
		const box = { x: Math.min(m.x, p.x), y: Math.min(m.y, p.y), w: Math.abs(m.w), h: Math.abs(m.h) };
		const inside = elementsInBox(this.ed.store.elements, box, "contain");
		const ids = new Set(this.marqueeBase);
		for (const e of inside) for (const id of this.ed.targetsFor(e)) ids.add(id);
		this.ed.select(ids);
	}

	private updateResize(p: PointerInfo): void {
		const ed = this.ed;
		const f0 = this.frame0!;
		const handle = this.handle;
		if (!handle || handle === "rotate") return;
		const els = [...this.orig.values()];
		const corner = handle.length === 2;
		const single = els.length === 1 ? els[0]! : null;
		const aspect = corner && (p.shift || single?.type === "image" || single?.type === "text");
		const snapped = ed.snapPointTo([p.x, p.y], new Set(els.map((e) => e.id)), p.mod);
		ed.setGuides(snapped.guides);
		const next = resizeFrame(f0, handle, snapped.point, { aspect, fromCenter: p.alt });
		const patches = applyFrameChange(els, f0, next, corner);
		ed.setLive(ed.applyPatches(patches));
	}

	private updateRotate(p: PointerInfo): void {
		const ed = this.ed;
		const f0 = this.frame0!;
		const c = frameCenter(f0);
		const a0 = Math.atan2(this.down.y - c[1], this.down.x - c[0]);
		const a1 = Math.atan2(p.y - c[1], p.x - c[0]);
		let delta = a1 - a0;
		if (p.shift) {
			const target = Math.round((f0.angle + delta) / ROTATE_STEP) * ROTATE_STEP;
			delta = target - f0.angle;
		}
		ed.setLive(ed.applyPatches(rotateElements([...this.orig.values()], c, delta)));
	}

	private updateEndpoint(p: PointerInfo): void {
		const ed = this.ed;
		const ep = this.endpoint!;
		const found = ed.store.get(ep.id);
		const conn = found?.type === "connector" ? found : undefined;
		if (!conn) return;
		const target = findBindTarget(ed.store.elements, [p.x, p.y], ed.tol(10), new Set([conn.id]));
		this.bindHover = target;
		const snapped: Pt = target ? [p.x, p.y] : ed.snapPointTo([p.x, p.y], new Set([conn.id]), p.mod).point;
		const abs = absolutePoints(conn).map((q): Pt => [q[0], q[1]]);
		abs[ep.which === "start" ? 0 : abs.length - 1] = snapped;
		const base = normalizeLinear(abs);
		const binding = makeBinding(target);
		const moved: ConnectorElement = { ...conn, ...base, [ep.which]: binding };
		const route = routeConnector(moved, ed.lookup);
		ed.applyPatches(new Map([[conn.id, { ...route, [ep.which]: binding }]]), false);
		ed.setLive([conn.id]);
		ed.refreshOverlay();
	}

	// ------------------------------------------------------------------------------ pointer up

	pointerUp(p: PointerInfo): void {
		const ed = this.ed;
		const mode = this.mode;
		this.mode = "idle";
		switch (mode) {
			case "pending":
				// A click on part of a multi-selection narrows it to the clicked group.
				if (!p.shift && this.wasSelected && this.hit && ed.store.state.selection.size > 1)
					ed.select(ed.targetsFor(this.hit));
				break;
			case "move": {
				ed.setLive([]);
				ed.reassignFramesFor(new Set(this.moveIds));
				ed.history.commit(this.duplicating ? "Duplicate" : "Move", this.before!);
				break;
			}
			case "resize":
			case "rotate":
				ed.setLive([]);
				ed.reassignFramesFor(new Set(this.orig.keys()));
				ed.history.commit(mode === "resize" ? "Resize" : "Rotate", this.before!);
				break;
			case "endpoint":
				ed.setLive([]);
				ed.history.commit("Edit connector", this.before!);
				break;
			case "quick":
				this.quick.release(p);
				break;
			case "marquee":
			default:
		}
		this.marquee = null;
		this.endpoint = null;
		this.handle = null;
		this.frame0 = null;
		this.bindHover = null;
		this.duplicating = false;
		ed.setGuides([]);
		this.cursorName = "default";
		ed.refreshOverlay();
	}

	// ------------------------------------------------------------------------------ hover / dblclick

	hover(p: PointerInfo): void {
		const ed = this.ed;
		const pt: Pt = [p.x, p.y];
		const sel = ed.selected();
		const unlocked = sel.length > 0 && sel.every((e) => !e.locked);
		let cursor = "default";
		let hoverEl: Element | null = null;
		const frame = unlocked ? frameOf(sel) : null;
		const single = sel.length === 1 ? sel[0]! : null;
		if (unlocked && single?.type === "connector") {
			const abs = absolutePoints(single);
			if (dist(pt, abs[0]!) <= ed.tol(10) || dist(pt, abs[abs.length - 1]!) <= ed.tol(10)) cursor = "crosshair";
		} else if (frame) {
			const h = hitHandle(frame, pt, ed.tol(8), ed.tol(26));
			if (h) cursor = handleCursor(h);
		}
		if (cursor === "default") {
			hoverEl = topElementAt(ed.store.elements, p.x, p.y, ed.tol(6)) ?? null;
			if (hoverEl) cursor = hoverEl.locked ? "default" : "move";
		}
		const quickChanged = this.quick.hover(p, hoverEl);
		if (this.quick.overHandle) cursor = "pointer";
		if (quickChanged || cursor !== this.cursorName || hoverEl?.id !== this.hoverEl?.id) {
			this.cursorName = cursor;
			this.hoverEl = hoverEl;
			ed.setCursor(cursor);
			ed.refreshOverlay();
		}
	}

	doubleClick(p: PointerInfo): void {
		const ed = this.ed;
		const el = topElementAt(ed.store.elements, p.x, p.y, ed.tol(6));
		if (el) ed.editElement(el.id, [p.x, p.y]);
		else ed.editNewText(p.x, p.y);
	}

	cancel(): void {
		this.quick.cancel();
		if (this.mode === "idle") return;
		const ed = this.ed;
		if (
			this.before &&
			(this.mode === "move" || this.mode === "resize" || this.mode === "rotate" || this.mode === "endpoint")
		) {
			ed.store.setElements(this.before.elements, this.before.assets);
			ed.select(this.before.selection);
		}
		this.mode = "idle";
		this.marquee = null;
		this.bindHover = null;
		ed.setLive([]);
		ed.setGuides([]);
	}

	// ------------------------------------------------------------------------------ overlay

	overlay(): ToolOverlay {
		const ed = this.ed;
		const items: OverlayItem[] = [];
		const sel = ed.selected();
		const moving = this.mode === "move" || this.mode === "resize" || this.mode === "rotate" || this.mode === "endpoint";

		if (this.hoverEl && !ed.store.state.selection.has(this.hoverEl.id) && this.mode === "idle") {
			items.push({ kind: "outline", id: this.hoverEl.id, stroke: "rgba(91,108,255,0.45)", width: 2 });
		}
		if (this.bindHover) {
			items.push({ kind: "outline", id: this.bindHover.el.id, stroke: "rgba(91,108,255,0.8)", width: 3 });
		}

		if (sel.length > 0) {
			const single = sel.length === 1 ? sel[0]! : null;
			if (single?.type === "connector") {
				items.push({ kind: "outline", id: single.id, stroke: "rgba(91,108,255,0.35)", width: 5 });
				if (!single.locked) {
					const abs = absolutePoints(single);
					for (const q of [abs[0]!, abs[abs.length - 1]!])
						items.push({ kind: "handle", x: q[0], y: q[1], shape: "circle", size: 10 });
				}
			} else {
				const frame = frameOf(sel);
				if (frame) {
					const corners = frameCorners(frame);
					items.push({
						kind: "polyline",
						points: corners,
						closed: true,
						stroke: ACCENT,
						width: single ? 1.5 : 1,
						dash: single ? undefined : [5, 4],
					});
					if (sel.length > 1) {
						for (const e of sel) items.push({ kind: "outline", id: e.id, stroke: "rgba(91,108,255,0.5)", width: 1.5 });
					}
					const locked = sel.some((e) => e.locked);
					if (!moving && !locked && !ed.isEditing) {
						const tiny = frame.w * ed.zoom < 28 || frame.h * ed.zoom < 28;
						for (const h of HANDLES) {
							if (tiny && h.length === 1) continue;
							const [x, y] = handlePoint(frame, h);
							items.push({ kind: "handle", x, y, shape: "square" });
						}
						const rh = rotateHandlePoint(frame, ed.tol(26));
						const top = handlePoint(frame, "n");
						items.push({ kind: "line", x1: top[0], y1: top[1], x2: rh[0], y2: rh[1], stroke: ACCENT, width: 1 });
						items.push({ kind: "handle", x: rh[0], y: rh[1], shape: "circle", size: 10 });
					}
					if (locked)
						items.push({ kind: "label", x: frameCenter(frame)[0], y: corners[2]![1] + ed.tol(8), text: "Locked" });
				}
			}
		}

		if (this.marquee) {
			const m = this.marquee;
			items.push({
				kind: "rect",
				x: Math.min(m.x, m.x + m.w),
				y: Math.min(m.y, m.y + m.h),
				w: Math.abs(m.w),
				h: Math.abs(m.h),
				stroke: ACCENT,
				fill: "rgba(91,108,255,0.08)",
				width: 1,
			});
		}
		if (this.mode === "idle" || this.mode === "quick") items.push(...this.quick.overlay());
		const transient = this.quick.transient();
		return transient.length > 0 ? { items, transient } : { items };
	}
}
