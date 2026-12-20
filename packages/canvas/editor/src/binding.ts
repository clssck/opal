import {
	absolutePoints,
	elementBounds,
	normalizeLinear,
	type Binding,
	type ConnectorElement,
	type Element,
	type ImageElement,
	type Id,
	type ShapeElement,
	type TableElement,
	type TextElement,
	type Vec2,
} from "@opal/canvas-model";
import {
	TABLE_HEADER_H,
	dist,
	distToPolyline,
	localToScene,
	normalize,
	outlinePolygon,
	pointInPolygon,
	rotatePoint,
	sceneToLocal,
	segmentPolygonHits,
	tableRowCenter,
	tableRowHeight,
	type Pt,
} from "@opal/canvas-render";
import { DOWN, LEFT, RIGHT, UP, dominantDir, routeElbow, type Dir, type ElbowEnd } from "./elbow";

/** Binding connectors to shapes, and re-routing them whenever a bound shape changes. */

export const BIND_GAP = 4;

export type Bindable = ShapeElement | ImageElement | TableElement | TextElement;

export function isBindable(el: Element): el is Bindable {
	return el.type === "shape" || el.type === "image" || el.type === "table" || el.type === "text";
}

export interface BindTarget {
	el: Bindable;
	/** Fixed attachment as box fractions; undefined means a floating endpoint. */
	anchor?: Vec2;
}

function elementCenterOf(el: Element): Pt {
	return [el.x + el.w / 2, el.y + el.h / 2];
}

/**
 * Topmost bindable element under (or within `tol` of) a scene point. Near a side midpoint the
 * result carries a fixed anchor (a "port"); on tables the anchor is the row under the pointer on
 * the nearer side; elsewhere the endpoint floats and finds its own spot on the outline.
 */
export function findBindTarget(
	elements: readonly Element[],
	p: Pt,
	tol: number,
	exclude?: ReadonlySet<Id>,
): BindTarget | null {
	for (let i = elements.length - 1; i >= 0; i--) {
		const el = elements[i]!;
		if (!isBindable(el) || exclude?.has(el.id)) continue;
		const poly = outlinePolygon(el);
		if (!pointInPolygon(p, poly) && distToPolyline(p, poly, true) > tol) continue;
		const l = sceneToLocal(el, p[0], p[1]);
		if (el.type === "table") {
			const row = Math.max(
				-1,
				Math.min(el.columns.length - 1, Math.floor((l[1] - TABLE_HEADER_H) / tableRowHeight(el))),
			);
			const cy = row < 0 ? TABLE_HEADER_H / 2 : tableRowCenter(el, row);
			return { el, anchor: [l[0] < el.w / 2 ? 0 : 1, cy / el.h] };
		}
		const portR = tol * 2;
		const ports: Vec2[] = [
			[0.5, 0],
			[1, 0.5],
			[0.5, 1],
			[0, 0.5],
		];
		for (const a of ports) {
			if (dist(l, [a[0] * el.w, a[1] * el.h]) <= portR) return { el, anchor: a };
		}
		return { el };
	}
	return null;
}

export function makeBinding(t: BindTarget | null): Binding | undefined {
	return t ? { elementId: t.el.id, anchor: t.anchor, gap: BIND_GAP } : undefined;
}

interface Attach {
	point: Pt;
	/** Unit direction pointing out of the shape at the attachment. */
	normal: Dir;
}

/** Axis the anchor sits on: x=0 is left, x=1 right, y=0 up, y=1 down; interior anchors use the nearest side. */
function anchorNormal(anchor: Vec2): Dir {
	const [ax, ay] = anchor;
	if (ax <= 0) return LEFT;
	if (ax >= 1) return RIGHT;
	if (ay <= 0) return UP;
	if (ay >= 1) return DOWN;
	return dominantDir([0.5, 0.5], [ax, ay]);
}

function rotateDir(d: Dir, angle: number): Dir {
	const r = rotatePoint([d[0], d[1]], [0, 0], angle);
	return dominantDir([0, 0], r);
}

const outlines = new WeakMap<Element, Pt[]>();

/** `outlinePolygon` of an element version, computed once however many connectors attach to it. The result must not be modified. */
export function cachedOutline(el: Element): Pt[] {
	let poly = outlines.get(el);
	if (!poly) {
		poly = outlinePolygon(el);
		outlines.set(el, poly);
	}
	return poly;
}

/** Where a connector end touches `target`, aiming at `towards` when the binding is floating. */
function attach(target: Element, b: Binding, towards: Pt, axisAligned: boolean): Attach {
	const gap = b.gap;
	if (b.anchor) {
		const base = localToScene(target, b.anchor[0] * target.w, b.anchor[1] * target.h);
		const normal = rotateDir(anchorNormal(b.anchor), target.angle);
		return { point: [base[0] + normal[0] * gap, base[1] + normal[1] * gap], normal };
	}
	const c = elementCenterOf(target);
	let dir: Pt = normalize([towards[0] - c[0], towards[1] - c[1]]);
	if (dir[0] === 0 && dir[1] === 0) dir = [1, 0];
	const axis = dominantDir(c, towards);
	if (axisAligned) dir = [axis[0], axis[1]];
	const hits = segmentPolygonHits(c, [c[0] + dir[0] * 1e5, c[1] + dir[1] * 1e5], cachedOutline(target));
	const edge = hits[0]?.point ?? c;
	return {
		point: [edge[0] + dir[0] * gap, edge[1] + dir[1] * gap],
		normal: axisAligned ? axis : dominantDir([0, 0], dir),
	};
}

function aimPoint(target: Element | undefined, b: Binding | undefined, fallback: Pt): Pt {
	if (!target || !b) return fallback;
	if (b.anchor) return localToScene(target, b.anchor[0] * target.w, b.anchor[1] * target.h);
	return elementCenterOf(target);
}

export type Lookup = (id: Id) => Element | undefined;

export interface Route {
	x: number;
	y: number;
	w: number;
	h: number;
	points: Vec2[];
}

/**
 * Compute a connector's geometry from its bindings and routing. Unbound ends keep their current
 * positions; a straight connector with no bindings keeps all of its points.
 */
export function routeConnector(conn: ConnectorElement, lookup: Lookup): Route {
	const abs = absolutePoints(conn);
	const s0 = abs[0]!;
	const e0 = abs[abs.length - 1]!;
	const sT = conn.start ? lookup(conn.start.elementId) : undefined;
	const eT = conn.end ? lookup(conn.end.elementId) : undefined;
	const sBound = !!sT && !!conn.start;
	const eBound = !!eT && !!conn.end;
	const elbow = conn.routing === "elbow";

	const sAim = aimPoint(eT, conn.end, e0);
	const S: Attach | null = sBound ? attach(sT!, conn.start!, sAim, elbow) : null;
	const eAim = S ? S.point : aimPoint(sT, conn.start, s0);
	const E: Attach | null = eBound ? attach(eT!, conn.end!, eAim, elbow) : null;
	// A floating start was aimed at the end's centre; re-aim at the final end point for accuracy.
	const S2 = sBound && !conn.start!.anchor && E ? attach(sT!, conn.start!, E.point, elbow) : S;
	const sp: Pt = S2 ? S2.point : s0;
	const ep: Pt = E ? E.point : e0;

	let pts: Pt[];
	if (elbow) {
		const a: ElbowEnd = { point: sp, heading: S2 ? S2.normal : null, box: sBound ? elementBounds(sT!) : null };
		const b: ElbowEnd = { point: ep, heading: E ? E.normal : null, box: eBound ? elementBounds(eT!) : null };
		pts = routeElbow(a, b);
	} else if (conn.routing === "curved") {
		const d = dist(sp, ep);
		const k = Math.min(80, Math.max(14, d * 0.25));
		if (S2 || E) {
			const m1: Pt = S2 ? [sp[0] + S2.normal[0] * k, sp[1] + S2.normal[1] * k] : sp;
			const m2: Pt = E ? [ep[0] + E.normal[0] * k, ep[1] + E.normal[1] * k] : ep;
			pts = [sp, ...(S2 ? [m1] : []), ...(E ? [m2] : []), ep];
		} else {
			pts = [sp, ep];
		}
	} else {
		pts = [sp, ...abs.slice(1, -1), ep];
	}
	return normalizeLinear(pts);
}

function samePoints(a: readonly Vec2[], b: readonly Vec2[]): boolean {
	return (
		a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i]![0]) < 1e-6 && Math.abs(p[1] - b[i]![1]) < 1e-6)
	);
}

/**
 * New geometry for every connector bound to one of `changed`. Bindings whose target no longer
 * exists are dropped. Connectors that are themselves in `skip` are left alone (they are being
 * dragged by the user). A route that is the connector's current shape moved as a whole patches
 * only x and y, so the connector keeps its points and its cached drawable stays valid.
 */
export function rerouteBound(
	elements: readonly Element[],
	lookup: Lookup,
	changed: ReadonlySet<Id>,
	skip?: ReadonlySet<Id>,
): Map<Id, Partial<ConnectorElement>> {
	const out = new Map<Id, Partial<ConnectorElement>>();
	for (const el of elements) {
		if (el.type !== "connector" || skip?.has(el.id)) continue;
		const touches = (el.start && changed.has(el.start.elementId)) || (el.end && changed.has(el.end.elementId));
		if (!touches) continue;
		const patch: Partial<ConnectorElement> = {};
		if (el.start && !lookup(el.start.elementId)) patch.start = undefined;
		if (el.end && !lookup(el.end.elementId)) patch.end = undefined;
		const route = routeConnector({ ...el, ...patch }, lookup);
		if (samePoints(route.points, el.points)) {
			if (route.x !== el.x || route.y !== el.y) {
				patch.x = route.x;
				patch.y = route.y;
			}
		} else {
			Object.assign(patch, route);
		}
		if (Object.keys(patch).length > 0) out.set(el.id, patch);
	}
	return out;
}

/** Connectors with an end bound to any of `ids`. */
export function connectorsBoundTo(elements: readonly Element[], ids: ReadonlySet<Id>): ConnectorElement[] {
	return elements.filter(
		(e): e is ConnectorElement =>
			e.type === "connector" && !!((e.start && ids.has(e.start.elementId)) || (e.end && ids.has(e.end.elementId))),
	);
}
