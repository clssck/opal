import {
	elementBounds,
	type Box,
	type ConnectorElement,
	type Element,
	type Id,
	type ImageElement,
	type ShapeElement,
	type Vec2,
} from "@opal/canvas-model";
import { ACCENT, localToScene, type OverlayItem, type Pt } from "@opal/canvas-render";
import { BIND_GAP, findBindTarget, makeBinding, routeConnector, type BindTarget } from "./binding";
import type { Editor } from "./editor";
import { createConnector } from "./ops";
import type { Defaults } from "./store";
import type { PointerInfo } from "./tool";

/**
 * Quick-connect: little arrow handles on the sides of a shape or icon node. A click adds a connected
 * node next to it, a drag draws a bound connector. The first load carries only the handles and their gesture;
 * the actions that add nodes and connectors (`connect.ts`) load when a connection is first made.
 */

export type Side = "right" | "left" | "up" | "down";
export const SIDES: readonly Side[] = ["right", "down", "left", "up"];

export const VEC: Record<Side, Vec2> = { right: [1, 0], left: [-1, 0], up: [0, -1], down: [0, 1] };
export const ANCHOR: Record<Side, Vec2> = { right: [1, 0.5], left: [0, 0.5], up: [0.5, 0], down: [0.5, 1] };
export const OPPOSITE: Record<Side, Side> = { right: "left", left: "right", up: "down", down: "up" };

/** Height an icon's label takes below the picture. */
export const LABEL_ROOM = 30;

export type ConnectNode = ShapeElement | ImageElement;

/** Shapes and icon images can be connected with handles; tables, text and frames cannot. */
export function isConnectNode(el: Element | undefined | null): el is ConnectNode {
	return !!el && (el.type === "shape" || el.type === "image");
}

/** Box a node occupies including the label that hangs below an icon. */
export function footprint(el: Element): Box {
	const b = elementBounds(el);
	return el.type === "image" && el.label?.text ? { ...b, h: b.h + LABEL_ROOM } : b;
}

/** Scene point where a connector leaves `el` on `side`. */
export function sidePoint(el: Element, side: Side): Pt {
	const a = ANCHOR[side];
	return localToScene(el, a[0] * el.w, a[1] * el.h);
}

/** The connector a new one from `id` should look like: the latest one leaving it, else the latest one arriving. */
export function connectorLike(elements: readonly Element[], id: Id): ConnectorElement | undefined {
	let incoming: ConnectorElement | undefined;
	for (let i = elements.length - 1; i >= 0; i--) {
		const el = elements[i]!;
		if (el.type !== "connector") continue;
		if (el.start?.elementId === id) return el;
		if (!incoming && el.end?.elementId === id) incoming = el;
	}
	return incoming;
}

/** A connector through `points` from the defaults, or with the style, routing and heads of `like` when given. */
export function newConnector(d: Defaults, points: readonly Vec2[], like?: ConnectorElement): ConnectorElement {
	const base = createConnector(
		points,
		d,
		like ? { routing: like.routing, startHead: like.startHead, endHead: like.endHead } : {},
	);
	return like ? { ...base, style: { ...like.style } } : base;
}

/** The node reached from `id` through a connector, in the direction of `side`; null when none is connected that way. */
export function neighbourInDirection(elements: readonly Element[], id: Id, side: Side): Id | null {
	const byId = new Map(elements.map((e) => [e.id, e]));
	const here = byId.get(id);
	if (!here) return null;
	const c: Pt = [here.x + here.w / 2, here.y + here.h / 2];
	const v = VEC[side];
	let best: Id | null = null;
	let bestScore = Infinity;
	for (const el of elements) {
		if (el.type !== "connector") continue;
		const otherId =
			el.start?.elementId === id ? el.end?.elementId : el.end?.elementId === id ? el.start?.elementId : undefined;
		const other = otherId ? byId.get(otherId) : undefined;
		if (!other || other.id === id) continue;
		const dx = other.x + other.w / 2 - c[0];
		const dy = other.y + other.h / 2 - c[1];
		const len = Math.hypot(dx, dy) || 1;
		const cos = (dx * v[0] + dy * v[1]) / len;
		if (cos < 0.3) continue;
		const score = len * (1.5 - cos);
		if (score < bestScore) {
			bestScore = score;
			best = other.id;
		}
	}
	return best;
}

// ------------------------------------------------------------------------------------------ handles

const HANDLE_OFFSET_PX = 24;
/** The rotate handle sits above a selected shape; the top handle clears it. */
const HANDLE_OFFSET_UP_SELECTED_PX = 48;
const HANDLE_RADIUS_PX = 9;
const MIN_ZOOM_FOR_HANDLES = 0.3;
const DRAG_PX = 4;

/** Where the handle of `side` is drawn, scene units. The bottom handle of a captioned icon sits below its caption. */
export function handlePosition(el: Element, side: Side, zoom: number, selected: boolean): Pt {
	const captionRoom = side === "down" && el.type === "image" && el.label?.text ? LABEL_ROOM : 0;
	const off = (side === "up" && selected ? HANDLE_OFFSET_UP_SELECTED_PX : HANDLE_OFFSET_PX) / zoom + captionRoom;
	const [px, py] = sidePoint(el, side);
	const v = VEC[side];
	const cos = Math.cos(el.angle);
	const sin = Math.sin(el.angle);
	return [px + (v[0] * cos - v[1] * sin) * off, py + (v[0] * sin + v[1] * cos) * off];
}

/** The side whose handle is under `p` (scene point), if any. */
export function handleAt(el: Element, p: Pt, zoom: number, selected: boolean): Side | null {
	const r = (HANDLE_RADIUS_PX + 2) / zoom;
	for (const side of SIDES) {
		const [x, y] = handlePosition(el, side, zoom, selected);
		if (Math.hypot(p[0] - x, p[1] - y) <= r) return side;
	}
	return null;
}

interface Drag {
	id: Id;
	side: Side;
	start: Pt;
	end: Pt;
	target: BindTarget | null;
}

/**
 * Hover/selection handles and the gesture on them. The select tool owns one and forwards pointer
 * events; clicking a handle goes to `Editor.quickClick`, dropping a drag on empty canvas to
 * `Editor.quickDrop`, dropping it on a node binds a connector there.
 */
export class QuickConnect {
	private hovered: Id | null = null;
	private hot: Side | null = null;
	private down: { id: Id; side: Side; sx: number; sy: number } | null = null;
	private drag: Drag | null = null;

	constructor(private readonly ed: Editor) {}

	/** The node whose handles are showing: the hovered one, else the single selected one. */
	private owner(): ConnectNode | null {
		if (this.ed.isEditing || this.ed.zoom < MIN_ZOOM_FOR_HANDLES) return null;
		const sel = this.ed.store.state.selection;
		const id = this.hovered ?? (sel.size === 1 ? [...sel][0]! : null);
		const el = id ? this.ed.store.get(id) : undefined;
		return isConnectNode(el) && !el.locked ? el : null;
	}

	private isSelected(el: Element): boolean {
		const sel = this.ed.store.state.selection;
		return sel.size === 1 && sel.has(el.id);
	}

	get active(): boolean {
		return this.down !== null || this.drag !== null;
	}

	get overHandle(): boolean {
		return this.hot !== null;
	}

	/** Update from a pointer move without buttons. `under` is the element directly below the pointer. True when anything visible changed. */
	hover(p: PointerInfo, under: Element | null): boolean {
		const prevHovered = this.hovered;
		const prevHot = this.hot;
		const cur = this.owner();
		const pt: Pt = [p.x, p.y];
		this.hot = cur ? handleAt(cur, pt, this.ed.zoom, this.isSelected(cur)) : null;
		if (this.hot && cur) {
			this.hovered = cur.id;
		} else if (isConnectNode(under) && !under.locked) {
			this.hovered = under.id;
		} else if (cur && this.hovered === cur.id && this.near(cur, pt)) {
			this.hovered = cur.id;
		} else {
			this.hovered = null;
		}
		return this.hovered !== prevHovered || this.hot !== prevHot;
	}

	/** Pointer within reach of the node's handles, so moving from the node onto a handle does not drop them. */
	private near(el: Element, p: Pt): boolean {
		const b = elementBounds(el);
		const m = (HANDLE_OFFSET_UP_SELECTED_PX + HANDLE_RADIUS_PX) / this.ed.zoom;
		return p[0] >= b.x - m && p[0] <= b.x + b.w + m && p[1] >= b.y - m && p[1] <= b.y + b.h + m;
	}

	/** Pointer down: true when it landed on a handle (the gesture is ours). */
	press(p: PointerInfo): boolean {
		const el = this.owner();
		if (!el) return false;
		const side = handleAt(el, [p.x, p.y], this.ed.zoom, this.isSelected(el));
		if (!side) return false;
		this.down = { id: el.id, side, sx: p.sx, sy: p.sy };
		return true;
	}

	move(p: PointerInfo): void {
		const d = this.down;
		if (!d) return;
		const src = this.ed.store.get(d.id);
		if (!isConnectNode(src)) {
			this.cancel();
			return;
		}
		if (!this.drag && Math.hypot(p.sx - d.sx, p.sy - d.sy) < DRAG_PX) return;
		const target = findBindTarget(this.ed.store.elements, [p.x, p.y], this.ed.tol(10), new Set([d.id]));
		const end: Pt = target ? [p.x, p.y] : this.ed.snapPointTo([p.x, p.y], new Set([d.id]), p.mod).point;
		this.drag = { id: d.id, side: d.side, start: sidePoint(src, d.side), end, target };
		this.ed.refreshOverlay();
	}

	release(p: PointerInfo): void {
		const d = this.down;
		const drag = this.drag;
		this.down = null;
		this.drag = null;
		this.hot = null;
		this.hovered = null;
		this.ed.refreshOverlay();
		if (!d) return;
		if (!drag) {
			this.ed.quickClick(d.id, d.side);
			return;
		}
		if (drag.target && drag.target.el.id !== d.id) {
			this.ed.connectBound(d.id, drag.target, d.side);
		} else {
			this.ed.quickDrop(d.id, d.side, [p.x, p.y]);
		}
	}

	cancel(): void {
		this.down = null;
		this.drag = null;
	}

	/** The connector being dragged, for the overlay's transient layer. */
	transient(): Element[] {
		const d = this.drag;
		const src = d ? this.ed.store.get(d.id) : undefined;
		if (!d || !isConnectNode(src)) return [];
		const base = newConnector(
			this.ed.store.state.defaults,
			[d.start, d.end],
			connectorLike(this.ed.store.elements, src.id),
		);
		const bound: ConnectorElement = {
			...base,
			start: { elementId: src.id, anchor: ANCHOR[d.side], gap: BIND_GAP },
			end: makeBinding(d.target),
		};
		return [{ ...bound, ...routeConnector(bound, this.ed.lookup) }];
	}

	overlay(): OverlayItem[] {
		const items: OverlayItem[] = [];
		const drag = this.drag;
		if (drag?.target) items.push({ kind: "outline", id: drag.target.el.id, stroke: "rgba(91,108,255,0.8)", width: 3 });
		const el = this.owner();
		if (!el || this.drag) return items;
		const z = this.ed.zoom;
		const selected = this.isSelected(el);
		for (const side of SIDES) {
			const [x, y] = handlePosition(el, side, z, selected);
			const hot = this.hot === side;
			items.push({
				kind: "handle",
				x,
				y,
				shape: "circle",
				size: hot ? HANDLE_RADIUS_PX * 2 + 2 : HANDLE_RADIUS_PX * 2,
				fill: hot ? ACCENT : "#ffffff",
			});
			const v = VEC[side];
			const k = 1 / z;
			const tip: Pt = [x + v[0] * 3.5 * k, y + v[1] * 3.5 * k];
			const wing = (s: number): Pt => [x - v[0] * 2.5 * k - v[1] * s * 4 * k, y - v[1] * 2.5 * k + v[0] * s * 4 * k];
			items.push({ kind: "polyline", points: [wing(-1), tip, wing(1)], stroke: hot ? "#ffffff" : ACCENT, width: 1.6 });
		}
		return items;
	}
}
