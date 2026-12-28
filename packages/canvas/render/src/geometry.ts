import type {
	ArrowHead,
	Box,
	ConnectorElement,
	Element,
	FreedrawElement,
	ImageElement,
	Routing,
	ShapeKind,
	Style,
	TableElement,
} from "@opal/canvas-model";
import { elementBounds, unrotatedBox } from "@opal/canvas-model";
import { dist, normalize, pointAlong, rotatePoint, type Pt } from "./math";
import type { Rect } from "./types";

/** Local coordinates have their origin at the element's (x, y); rotation is about the box centre. */

export type LinearElement = ConnectorElement | FreedrawElement;

export function isLinear(el: Element): el is LinearElement {
	return el.type === "connector" || el.type === "freedraw";
}

export function boxesIntersect(a: Box, b: Box): boolean {
	return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

export function boxContains(outer: Box, inner: Box): boolean {
	return (
		inner.x >= outer.x &&
		inner.y >= outer.y &&
		inner.x + inner.w <= outer.x + outer.w &&
		inner.y + inner.h <= outer.y + outer.h
	);
}

export function elementCenter(el: Element): Pt {
	const b = elementBounds(el);
	return [b.x + b.w / 2, b.y + b.h / 2];
}

function pivot(el: Element): Pt {
	return [el.x + el.w / 2, el.y + el.h / 2];
}

/** Element-local point to scene point. */
export function localToScene(el: Element, lx: number, ly: number): Pt {
	const p: Pt = [el.x + lx, el.y + ly];
	return isLinear(el) ? p : rotatePoint(p, pivot(el), el.angle);
}

/** Scene point to element-local point. */
export function sceneToLocal(el: Element, sx: number, sy: number): Pt {
	const p = isLinear(el) ? ([sx, sy] as const) : rotatePoint([sx, sy], pivot(el), -el.angle);
	return [p[0] - el.x, p[1] - el.y];
}

/** Side of the link badge in scene units. */
export const LINK_BADGE_SIZE = 20;

/** Where an element's link badge sits, in element-local space: straddling the top-right corner of its box. */
export function linkBadgeRect(el: Element): Rect {
	const b = isLinear(el) ? unrotatedBox(el) : { x: el.x, y: el.y, w: el.w, h: el.h };
	const s = LINK_BADGE_SIZE;
	return { x: b.x - el.x + b.w - s * 0.6, y: b.y - el.y - s * 0.4, w: s, h: s };
}

/** True when the scene point (x, y) is on the element's link badge, with `tol` scene units of slack. */
export function linkBadgeHit(el: Element, x: number, y: number, tol: number): boolean {
	if (!el.link) return false;
	const [lx, ly] = sceneToLocal(el, x, y);
	const r = linkBadgeRect(el);
	return lx >= r.x - tol && lx <= r.x + r.w + tol && ly >= r.y - tol && ly <= r.y + r.h + tol;
}

/** Canvas/SVG affine `[a, b, c, d, e, f]` mapping element-local space to scene space. */
export function localTransform(el: Element): [number, number, number, number, number, number] {
	if (isLinear(el) || el.angle === 0) return [1, 0, 0, 1, el.x, el.y];
	const cos = Math.cos(el.angle);
	const sin = Math.sin(el.angle);
	const cx = el.x + el.w / 2;
	const cy = el.y + el.h / 2;
	// translate(c) rotate(angle) translate(-w/2, -h/2)
	const e = cx - cos * (el.w / 2) + sin * (el.h / 2);
	const f = cy - sin * (el.w / 2) - cos * (el.h / 2);
	return [cos, sin, -sin, cos, e, f];
}

// ---------------------------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------------------------

const f = (n: number) => Math.round(n * 100) / 100;

function cylinderRy(w: number, h: number): number {
	return Math.min(h * 0.15, w * 0.25);
}

function noteFold(w: number, h: number): number {
	return Math.min(w, h) * 0.2;
}

function documentWave(h: number): number {
	return h * 0.14;
}

const CLOUD_BUMPS = 9;
const CLOUD_INSET = 0.84;

/** SVG path data for a shape outline (and interior details such as a cylinder rim) in local space. */
export function shapePath(kind: ShapeKind, w: number, h: number, radius = 0): string {
	switch (kind) {
		case "rectangle": {
			const r = Math.min(radius, w / 2, h / 2);
			if (r <= 0) return `M0 0H${f(w)}V${f(h)}H0Z`;
			return `M${f(r)} 0H${f(w - r)}A${f(r)} ${f(r)} 0 0 1 ${f(w)} ${f(r)}V${f(h - r)}A${f(r)} ${f(r)} 0 0 1 ${f(w - r)} ${f(h)}H${f(r)}A${f(r)} ${f(r)} 0 0 1 0 ${f(h - r)}V${f(r)}A${f(r)} ${f(r)} 0 0 1 ${f(r)} 0Z`;
		}
		case "ellipse": {
			const rx = w / 2;
			const ry = h / 2;
			return `M0 ${f(ry)}A${f(rx)} ${f(ry)} 0 1 1 ${f(w)} ${f(ry)}A${f(rx)} ${f(ry)} 0 1 1 0 ${f(ry)}Z`;
		}
		case "diamond":
			return `M${f(w / 2)} 0L${f(w)} ${f(h / 2)}L${f(w / 2)} ${f(h)}L0 ${f(h / 2)}Z`;
		case "triangle":
			return `M${f(w / 2)} 0L${f(w)} ${f(h)}L0 ${f(h)}Z`;
		case "parallelogram": {
			const s = w * 0.2;
			return `M${f(s)} 0H${f(w)}L${f(w - s)} ${f(h)}H0Z`;
		}
		case "hexagon": {
			const s = w * 0.25;
			return `M${f(s)} 0H${f(w - s)}L${f(w)} ${f(h / 2)}L${f(w - s)} ${f(h)}H${f(s)}L0 ${f(h / 2)}Z`;
		}
		case "cylinder": {
			const ry = cylinderRy(w, h);
			const rx = w / 2;
			return `M0 ${f(ry)}A${f(rx)} ${f(ry)} 0 0 1 ${f(w)} ${f(ry)}V${f(h - ry)}A${f(rx)} ${f(ry)} 0 0 1 0 ${f(h - ry)}ZM0 ${f(ry)}A${f(rx)} ${f(ry)} 0 0 0 ${f(w)} ${f(ry)}`;
		}
		case "document": {
			const d = documentWave(h);
			const yb = h - d;
			return `M0 0H${f(w)}V${f(yb)}Q${f(w * 0.75)} ${f(yb - 2 * d)} ${f(w / 2)} ${f(yb)}T0 ${f(yb)}Z`;
		}
		case "cloud": {
			const rx = (w / 2) * CLOUD_INSET;
			const ry = (h / 2) * CLOUD_INSET;
			const cx = w / 2;
			const cy = h / 2;
			const pts: Pt[] = [];
			for (let i = 0; i < CLOUD_BUMPS; i++) {
				const a = (Math.PI * 2 * i) / CLOUD_BUMPS - Math.PI / 2;
				pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
			}
			let d = `M${f(pts[0]![0])} ${f(pts[0]![1])}`;
			for (let i = 1; i <= CLOUD_BUMPS; i++) {
				const p = pts[i % CLOUD_BUMPS]!;
				const q = pts[i - 1]!;
				const r = dist(p, q) * 0.62;
				d += `A${f(r)} ${f(r)} 0 0 1 ${f(p[0])} ${f(p[1])}`;
			}
			return `${d}Z`;
		}
		case "note": {
			const fold = noteFold(w, h);
			return `M0 0H${f(w - fold)}L${f(w)} ${f(fold)}V${f(h)}H0ZM${f(w - fold)} 0V${f(fold)}H${f(w)}`;
		}
	}
}

/** Closed polygon approximating the outline; used for hit-testing and connector binding. */
export function shapePolygon(kind: ShapeKind, w: number, h: number): Pt[] {
	switch (kind) {
		case "ellipse":
		case "cloud": {
			const n = 48;
			const out: Pt[] = [];
			for (let i = 0; i < n; i++) {
				const a = (Math.PI * 2 * i) / n;
				out.push([w / 2 + (Math.cos(a) * w) / 2, h / 2 + (Math.sin(a) * h) / 2]);
			}
			return out;
		}
		case "diamond":
			return [
				[w / 2, 0],
				[w, h / 2],
				[w / 2, h],
				[0, h / 2],
			];
		case "triangle":
			return [
				[w / 2, 0],
				[w, h],
				[0, h],
			];
		case "parallelogram": {
			const s = w * 0.2;
			return [
				[s, 0],
				[w, 0],
				[w - s, h],
				[0, h],
			];
		}
		case "hexagon": {
			const s = w * 0.25;
			return [
				[s, 0],
				[w - s, 0],
				[w, h / 2],
				[w - s, h],
				[s, h],
				[0, h / 2],
			];
		}
		case "note": {
			const fold = noteFold(w, h);
			return [
				[0, 0],
				[w - fold, 0],
				[w, fold],
				[w, h],
				[0, h],
			];
		}
		default:
			return [
				[0, 0],
				[w, 0],
				[w, h],
				[0, h],
			];
	}
}

/** Area inside a shape where its label text may be laid out, in local space. */
export function shapeLabelRect(kind: ShapeKind, w: number, h: number): Rect {
	const pad = 8;
	let r: Rect;
	switch (kind) {
		case "ellipse":
		case "cloud":
			r = { x: w * 0.146 + 4, y: h * 0.146 + 4, w: w * 0.708 - 8, h: h * 0.708 - 8 };
			break;
		case "diamond":
			r = { x: w * 0.25, y: h * 0.25, w: w * 0.5, h: h * 0.5 };
			break;
		case "triangle":
			r = { x: w * 0.25, y: h * 0.42, w: w * 0.5, h: h * 0.5 };
			break;
		case "parallelogram":
			r = { x: w * 0.2 + 4, y: pad, w: w * 0.6 - 8, h: h - pad * 2 };
			break;
		case "hexagon":
			r = { x: w * 0.2, y: pad, w: w * 0.6, h: h - pad * 2 };
			break;
		case "cylinder": {
			const ry = cylinderRy(w, h);
			r = { x: pad, y: ry * 2 + 2, w: w - pad * 2, h: h - ry * 3 - 4 };
			break;
		}
		case "document":
			r = { x: pad, y: pad, w: w - pad * 2, h: h - pad * 2 - documentWave(h) };
			break;
		default:
			r = { x: pad, y: pad, w: w - pad * 2, h: h - pad * 2 };
	}
	return { x: r.x, y: r.y, w: Math.max(0, r.w), h: Math.max(0, r.h) };
}

/** The solid fill a shape's label sits on; undefined when the canvas shows through. */
export function labelFill(style: Style): string | undefined {
	return style.fillStyle === "solid" && style.fill !== "transparent" ? style.fill : undefined;
}

/** Where an image's label goes, local space. */
export function imageLabelRect(el: ImageElement): Rect {
	const pos = el.label?.position ?? "below";
	const lh = el.style.fontSize * 1.25;
	const w = Math.max(el.w, 120);
	const x = (el.w - w) / 2;
	return pos === "above" ? { x, y: -lh - 6, w, h: lh } : { x, y: el.h + 6, w, h: lh };
}

// ---------------------------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------------------------

export const TABLE_HEADER_H = 34;
export const TABLE_ROW_H = 26;
export const TABLE_MIN_W = 160;

export function tableHeight(columnCount: number): number {
	return TABLE_HEADER_H + Math.max(1, columnCount) * TABLE_ROW_H;
}

export function tableRowHeight(el: TableElement): number {
	return Math.max(1, el.h - TABLE_HEADER_H) / Math.max(1, el.columns.length);
}

/** Y of a row's centre in local space; `Binding.anchor[1]` of a table binding is this over `h`. */
export function tableRowCenter(el: TableElement, index: number): number {
	return TABLE_HEADER_H + (index + 0.5) * tableRowHeight(el);
}

// ---------------------------------------------------------------------------------------------
// Connectors
// ---------------------------------------------------------------------------------------------

type Cubic = readonly [Pt, Pt, Pt, Pt];

/** Catmull-Rom spline through the points expressed as cubic Béziers. */
function curveSegments(pts: readonly Pt[]): Cubic[] {
	const out: Cubic[] = [];
	for (let i = 0; i < pts.length - 1; i++) {
		const p0 = pts[Math.max(0, i - 1)]!;
		const p1 = pts[i]!;
		const p2 = pts[i + 1]!;
		const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
		out.push([
			p1,
			[p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
			[p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
			p2,
		]);
	}
	return out;
}

function roundedPolylinePath(pts: readonly Pt[], radius: number): string {
	const first = pts[0];
	if (!first) return "";
	let d = `M${f(first[0])} ${f(first[1])}`;
	for (let i = 1; i < pts.length; i++) {
		const cur = pts[i]!;
		const next = pts[i + 1];
		const prev = pts[i - 1]!;
		if (!next || radius <= 0) {
			d += `L${f(cur[0])} ${f(cur[1])}`;
			continue;
		}
		const r = Math.min(radius, dist(prev, cur) / 2, dist(cur, next) / 2);
		const a = normalize([prev[0] - cur[0], prev[1] - cur[1]]);
		const b = normalize([next[0] - cur[0], next[1] - cur[1]]);
		d += `L${f(cur[0] + a[0] * r)} ${f(cur[1] + a[1] * r)}Q${f(cur[0])} ${f(cur[1])} ${f(cur[0] + b[0] * r)} ${f(cur[1] + b[1] * r)}`;
	}
	return d;
}

/** SVG path data for a connector route given in its own local space. */
export function connectorPathD(points: readonly Pt[], routing: Routing, radius: number): string {
	if (points.length < 2) return "";
	if (routing === "curved" && points.length > 2) {
		const segs = curveSegments(points);
		let d = `M${f(points[0]![0])} ${f(points[0]![1])}`;
		for (const [, c1, c2, p] of segs) d += `C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p[0])} ${f(p[1])}`;
		return d;
	}
	return roundedPolylinePath(points, routing === "elbow" ? radius : 0);
}

function cubicAt(c: Cubic, t: number): Pt {
	const u = 1 - t;
	const a = u * u * u;
	const b = 3 * u * u * t;
	const cc = 3 * u * t * t;
	const d = t * t * t;
	return [
		a * c[0][0] + b * c[1][0] + cc * c[2][0] + d * c[3][0],
		a * c[0][1] + b * c[1][1] + cc * c[2][1] + d * c[3][1],
	];
}

/** Dense polyline of a connector's path, local coordinates. Straight and elbow routes return their points. */
export function sampleConnector(points: readonly Pt[], routing: Routing): Pt[] {
	if (routing !== "curved" || points.length < 3) return points.slice();
	const out: Pt[] = [points[0]!];
	for (const seg of curveSegments(points)) for (let i = 1; i <= 12; i++) out.push(cubicAt(seg, i / 12));
	return out;
}

/** Sampled connector path in scene coordinates. */
export function connectorScenePath(el: ConnectorElement): Pt[] {
	return sampleConnector(el.points, el.routing).map(([x, y]) => [el.x + x, el.y + y] as const);
}

/** Midpoint (arc length) of a connector in scene space, with the tangent there. */
export function connectorLabelAnchor(el: ConnectorElement): { point: Pt; tangent: Pt } {
	return pointAlong(connectorScenePath(el), 0.5);
}

// ---------------------------------------------------------------------------------------------
// Arrow heads
// ---------------------------------------------------------------------------------------------

export interface HeadShape {
	d: string;
	/** `stroke`: filled with the line colour; `bg`: knocked out with the background; `none`: open. */
	fill: "stroke" | "bg" | "none";
}

export function headSize(strokeWidth: number): number {
	return 12 + strokeWidth * 2;
}

function circleD(c: Pt, r: number): string {
	return `M${f(c[0] - r)} ${f(c[1])}A${f(r)} ${f(r)} 0 1 0 ${f(c[0] + r)} ${f(c[1])}A${f(r)} ${f(r)} 0 1 0 ${f(c[0] - r)} ${f(c[1])}Z`;
}

/**
 * Geometry of an arrow head. `tip` is where the head touches the target and `back` the unit
 * vector from the tip back along the line. For the crow's-foot heads the entity is at the tip,
 * so the bar/circle sit progressively farther from it, as in standard ERD notation.
 */
export function headShapes(head: ArrowHead, tip: Pt, back: Pt, size: number): HeadShape[] {
	if (head === "none") return [];
	const n: Pt = [-back[1], back[0]];
	const P = (along: number, across: number): Pt => [
		tip[0] + back[0] * along + n[0] * across,
		tip[1] + back[1] * along + n[1] * across,
	];
	const pt = (p: Pt) => `${f(p[0])} ${f(p[1])}`;
	const line = (a: Pt, b: Pt) => `M${pt(a)}L${pt(b)}`;
	const s = size;
	const foot = s * 1.1;
	const footW = s * 0.6;
	const barW = s * 0.55;
	const bar = (at: number): HeadShape => ({ d: line(P(at, barW), P(at, -barW)), fill: "none" });
	const crow = (): HeadShape => ({
		d: `${line(P(foot, 0), P(0, footW))}${line(P(foot, 0), P(0, -footW))}${line(P(foot, 0), tip)}`,
		fill: "none",
	});
	const ring = (at: number): HeadShape => ({ d: circleD(P(at + s * 0.3, 0), s * 0.3), fill: "bg" });
	switch (head) {
		case "arrow":
			return [{ d: `M${pt(P(s, s * 0.42))}L${pt(tip)}L${pt(P(s, -s * 0.42))}`, fill: "none" }];
		case "triangle":
		case "triangle-outline":
			return [
				{ d: `M${pt(tip)}L${pt(P(s, s * 0.4))}L${pt(P(s, -s * 0.4))}Z`, fill: head === "triangle" ? "stroke" : "bg" },
			];
		case "dot":
			return [{ d: circleD(P(s * 0.3, 0), s * 0.3), fill: "stroke" }];
		case "circle-outline":
			return [{ d: circleD(P(s * 0.35, 0), s * 0.35), fill: "bg" }];
		case "bar":
			return [{ d: line(P(0, s * 0.6), P(0, -s * 0.6)), fill: "none" }];
		case "diamond":
		case "diamond-outline":
			return [
				{
					d: `M${pt(tip)}L${pt(P(s * 0.7, s * 0.4))}L${pt(P(s * 1.4, 0))}L${pt(P(s * 0.7, -s * 0.4))}Z`,
					fill: head === "diamond" ? "stroke" : "bg",
				},
			];
		case "one":
			return [bar(s * 0.45)];
		case "one-only":
			return [bar(s * 0.45), bar(s * 0.85)];
		case "many":
			return [crow()];
		case "zero-or-one":
			return [bar(s * 0.45), ring(s * 0.45 + s * 0.2)];
		case "one-or-many":
			return [crow(), bar(foot + s * 0.25)];
		case "zero-or-many":
			return [crow(), ring(foot + s * 0.2)];
	}
}

/** Unit vector pointing from `tip` back along the path; falls back to +x for degenerate paths. */
export function headBack(path: readonly Pt[], atEnd: boolean): { tip: Pt; back: Pt } {
	const n = path.length;
	const tip = atEnd ? path[n - 1]! : path[0]!;
	for (let i = 1; i < n; i++) {
		const other = atEnd ? path[n - 1 - i]! : path[i]!;
		if (dist(tip, other) > 0.01) return { tip, back: normalize([other[0] - tip[0], other[1] - tip[1]]) };
	}
	return { tip, back: [1, 0] };
}

// ---------------------------------------------------------------------------------------------
// Outlines in scene space (binding, snapping, selection)
// ---------------------------------------------------------------------------------------------

/** Closed polygon of a non-linear element's outline in scene coordinates. */
export function outlinePolygon(el: Element): Pt[] {
	if (isLinear(el)) return boundsPolygon(elementBounds(el));
	const local = el.type === "shape" ? shapePolygon(el.shape, el.w, el.h) : shapePolygon("rectangle", el.w, el.h);
	return local.map(([x, y]) => localToScene(el, x, y));
}

export function boundsPolygon(b: Box): Pt[] {
	return [
		[b.x, b.y],
		[b.x + b.w, b.y],
		[b.x + b.w, b.y + b.h],
		[b.x, b.y + b.h],
	];
}

/** Axis-aligned scene bounds of a rectangle given in element-local coordinates. */
export function localRectToScene(el: Element, r: Rect): Box {
	const [a, b, c, d, e, f] = localTransform(el);
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const [lx, ly] of [
		[r.x, r.y],
		[r.x + r.w, r.y],
		[r.x, r.y + r.h],
		[r.x + r.w, r.y + r.h],
	] as const) {
		const px = a * lx + c * ly + e;
		const py = b * lx + d * ly + f;
		if (px < minX) minX = px;
		if (px > maxX) maxX = px;
		if (py < minY) minY = py;
		if (py > maxY) maxY = py;
	}
	return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
