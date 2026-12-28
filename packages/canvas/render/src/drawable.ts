import type {
	ConnectorElement,
	Element,
	FrameElement,
	FreedrawElement,
	ImageElement,
	Id,
	ShapeElement,
	Style,
	TableElement,
	TextElement,
} from "@opal/canvas-model";
import { getStroke } from "perfect-freehand";
import type { OpSet, Options, ResolvedOptions } from "roughjs/bin/core";
import { RoughGenerator } from "roughjs/bin/generator";
import { svgPath } from "roughjs/bin/renderer";
import type { Drawable, DrawOp, Rect, TextOp } from "./types";
import { BACKGROUND } from "./types";
import {
	TABLE_HEADER_H,
	connectorPathD,
	headBack,
	headShapes,
	headSize,
	imageLabelRect,
	linkBadgeRect,
	sampleConnector,
	labelFill,
	shapeLabelRect,
	shapePath,
} from "./geometry";
import { boundsOfPoints, pointAlong, type Pt } from "./math";
import { seedFor } from "./seed";
import { fitFontSize, fontString, layoutText, LINE_HEIGHT, textWidth } from "./text";

/**
 * Builds backend-neutral drawables (see `Drawable`) for every element type. Sketchy styling comes
 * from rough.js when `roughness > 0`; at 0 strokes are exact geometry. Everything is a pure
 * function of the element, seeded from its id, so a redraw or an export never jitters.
 */

const gen = new RoughGenerator();

const f = (n: number) => Math.round(n * 100) / 100;

/**
 * The sets `gen.path(d, options)` returns for an outline without a fill. `gen.path` also samples the path into
 * polygons for a fill it does not draw; this skips that and returns the same sets.
 */
export function roughOutlineSets(d: string, options: Options): OpSet[] {
	const o: ResolvedOptions = { ...gen.defaultOptions, ...options };
	if (!d || o.stroke === "none") return [];
	return [svgPath(d.replace(/\n/g, " ").replace(/(-\s)/g, "-"), o)];
}

/** `#rrggbb` with alpha, falling back to the colour unchanged for other formats. */
export function withAlpha(color: string, alpha: number): string {
	if (/^#[0-9a-f]{6}$/i.test(color))
		return (
			color +
			Math.round(alpha * 255)
				.toString(16)
				.padStart(2, "0")
		);
	return color;
}

function hasFill(style: Style): boolean {
	return style.fill !== "transparent" && style.fillStyle !== "none";
}

function dashFor(style: Style): { dash?: number[]; cap: "round" | "butt" } {
	const w = style.strokeWidth;
	if (style.strokeStyle === "dashed") return { dash: [w * 4 + 4, w * 3 + 3], cap: "butt" };
	if (style.strokeStyle === "dotted") return { dash: [0.1, w * 2 + 4], cap: "round" };
	return { cap: "round" };
}

interface Builder {
	ops: DrawOp[];
	costly: boolean;
	/** Extra bounds contributed by non-path content (text, heads). */
	extent: Rect[];
}

function newBuilder(): Builder {
	return { ops: [], costly: false, extent: [] };
}

interface EmitOptions {
	d: string;
	style: Style;
	seed: number;
	/** Paint the interior using the style's fill. */
	fillable: boolean;
	/** Draw the outline. */
	stroke?: boolean;
	/** Ellipses get rough.js' own ellipse generator, which looks better than a sampled path. */
	ellipse?: { w: number; h: number };
	/** Scales sketch wobble; arrow heads use less than the main line. */
	roughScale?: number;
}

/** Emit fill and stroke ops for one outline, sketchy or crisp depending on the style. */
function emitPath(b: Builder, o: EmitOptions): void {
	const { style } = o;
	const filled = o.fillable && hasFill(style);
	const stroked = (o.stroke ?? true) && style.strokeWidth > 0 && style.stroke !== "transparent";
	const sw = style.strokeWidth;
	const rough = style.roughness > 0;
	const { dash, cap } = dashFor(style);
	const roughness = style.roughness * (o.roughScale ?? 1);

	if (!rough && !filled) {
		if (stroked) b.ops.push({ kind: "path", d: o.d, stroke: style.stroke, width: sw, dash, cap });
		return;
	}
	if (!rough && style.fillStyle === "solid") {
		b.ops.push({ kind: "path", d: o.d, fill: style.fill });
		if (stroked) b.ops.push({ kind: "path", d: o.d, stroke: style.stroke, width: sw, dash, cap });
		return;
	}

	const options = {
		seed: o.seed,
		roughness,
		strokeWidth: sw,
		stroke: style.stroke,
		fill: filled ? style.fill : undefined,
		fillStyle: style.fillStyle === "none" ? "solid" : style.fillStyle,
		fillWeight: Math.max(0.5, sw / 2),
		hachureGap: Math.max(4, sw * 4),
		curveFitting: 0.95,
		preserveVertices: true,
		disableMultiStroke: dash !== undefined,
		disableMultiStrokeFill: true,
	};
	const sets = o.ellipse
		? gen.ellipse(o.ellipse.w / 2, o.ellipse.h / 2, o.ellipse.w, o.ellipse.h, options).sets
		: filled
			? gen.path(o.d, options).sets
			: roughOutlineSets(o.d, options);
	if (rough) b.costly = true;
	// rough.js emits fill sets before the outline; keep that order so strokes sit on top.
	for (const set of sets) {
		if (set.type === "path") continue;
		const d = gen.opsToPath(set);
		if (set.type === "fillPath") b.ops.push({ kind: "path", d, fill: style.fill });
		else b.ops.push({ kind: "path", d, stroke: style.fill, width: options.fillWeight, cap: "butt" });
	}
	if (stroked) {
		if (rough) {
			for (const set of sets) {
				if (set.type === "path")
					b.ops.push({ kind: "path", d: gen.opsToPath(set), stroke: style.stroke, width: sw, dash, cap });
			}
		} else {
			b.ops.push({ kind: "path", d: o.d, stroke: style.stroke, width: sw, dash, cap });
		}
	}
}

interface BlockOptions {
	text: string;
	rect: Rect;
	style: Style;
	/** Overrides `style.fontSize`. */
	size?: number;
	weight?: 400 | 700;
	color?: string;
	align?: TextOp["align"];
	vAlign?: Style["verticalAlign"];
	/** Lay out on a single line without wrapping. */
	noWrap?: boolean;
	slack?: boolean;
	/** Solid fill behind the text. */
	on?: string;
}

/** Lay out a block of text inside `rect`, aligned by the style. */
function textBlock(o: BlockOptions): TextOp {
	const size = o.size ?? o.style.fontSize;
	const weight = o.weight ?? 400;
	const layout = layoutText(o.text, {
		family: o.style.fontFamily,
		size,
		weight,
		wrapWidth: o.noWrap ? 0 : o.rect.w,
		slack: o.slack,
	});
	const v = o.vAlign ?? o.style.verticalAlign;
	const y =
		v === "top"
			? o.rect.y
			: v === "bottom"
				? o.rect.y + o.rect.h - layout.height
				: o.rect.y + (o.rect.h - layout.height) / 2;
	return {
		kind: "text",
		lines: layout.lines,
		x: o.rect.x,
		y,
		w: o.rect.w,
		align: o.align ?? o.style.textAlign,
		family: o.style.fontFamily,
		size,
		weight,
		lineHeight: layout.lineHeight,
		color: o.color ?? o.style.textColor,
		on: o.on,
	};
}

function textExtent(t: TextOp): Rect {
	const font = fontString(t.family, t.size, t.weight);
	let width = 0;
	for (const l of t.lines) width = Math.max(width, textWidth(l, font));
	const h = t.lines.length * t.lineHeight;
	const x = t.align === "left" ? t.x : t.align === "right" ? t.x + t.w - width : t.x + (t.w - width) / 2;
	return { x, y: t.y, w: width, h };
}

function rectPath(x: number, y: number, w: number, h: number): string {
	return `M${f(x)} ${f(y)}H${f(x + w)}V${f(y + h)}H${f(x)}Z`;
}

function finish(b: Builder, base: Rect, pad: number): Drawable {
	let minX = base.x - pad;
	let minY = base.y - pad;
	let maxX = base.x + base.w + pad;
	let maxY = base.y + base.h + pad;
	for (const r of b.extent) {
		minX = Math.min(minX, r.x);
		minY = Math.min(minY, r.y);
		maxX = Math.max(maxX, r.x + r.w);
		maxY = Math.max(maxY, r.y + r.h);
	}
	return {
		ops: b.ops,
		bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
		usesImages: b.ops.some((o) => o.kind === "image"),
		costly: b.costly,
	};
}

function strokePad(style: Style): number {
	return style.strokeWidth * 1.5 + style.roughness * 3 + 2;
}

// ---------------------------------------------------------------------------------------------

function buildShape(el: ShapeElement): Drawable {
	const b = newBuilder();
	const { style } = el;
	emitPath(b, {
		d: shapePath(el.shape, el.w, el.h, style.radius),
		style,
		seed: seedFor(el.id),
		fillable: true,
		ellipse: el.shape === "ellipse" ? { w: el.w, h: el.h } : undefined,
	});
	if (el.label?.text) {
		const rect = shapeLabelRect(el.shape, el.w, el.h);
		const size =
			el.shape === "note"
				? fitFontSize(el.label.text, { family: style.fontFamily, size: style.fontSize, wrapWidth: rect.w }, rect.h)
				: undefined;
		const t = textBlock({
			text: el.label.text,
			rect,
			style,
			size,
			slack: el.shape !== "note",
			on: labelFill(style),
		});
		b.ops.push(t);
		b.extent.push(textExtent(t));
	}
	return finish(b, { x: 0, y: 0, w: el.w, h: el.h }, strokePad(style));
}

function buildText(el: TextElement): Drawable {
	const b = newBuilder();
	const layout = layoutText(el.text, {
		family: el.style.fontFamily,
		size: el.style.fontSize,
		wrapWidth: el.autoSize ? 0 : el.w,
	});
	const w = Math.max(el.w, layout.width);
	const t = textBlock({
		text: el.text,
		rect: { x: 0, y: 0, w, h: Math.max(el.h, layout.height) },
		style: el.style,
		noWrap: el.autoSize,
		vAlign: el.autoSize ? "top" : el.style.verticalAlign,
	});
	b.ops.push(t);
	return finish(b, { x: 0, y: 0, w, h: Math.max(el.h, layout.height) }, 2);
}

function buildFreedraw(el: FreedrawElement): Drawable {
	const b = newBuilder();
	b.costly = true;
	const hasPressure = el.pressures.length === el.points.length;
	const input = el.points.map(([x, y], i) => [x, y, hasPressure ? (el.pressures[i] ?? 0.5) : 0.5]);
	const size = el.style.strokeWidth * 2.5 + 1;
	const outline = getStroke(input, {
		size,
		thinning: 0.5,
		smoothing: 0.5,
		streamline: 0.5,
		simulatePressure: !hasPressure,
		last: true,
	});
	if (outline.length > 2) {
		let d = `M${f(outline[0]![0])} ${f(outline[0]![1])}Q`;
		for (let i = 0; i < outline.length; i++) {
			const p = outline[i]!;
			const q = outline[(i + 1) % outline.length]!;
			d += `${f(p[0])} ${f(p[1])} ${f((p[0] + q[0]) / 2)} ${f((p[1] + q[1]) / 2)} `;
		}
		b.ops.push({ kind: "path", d: `${d}Z`, fill: el.style.stroke });
	}
	const pb = boundsOfPoints(el.points);
	return finish(b, pb, size);
}

function buildImage(el: ImageElement): Drawable {
	const b = newBuilder();
	b.ops.push({ kind: "image", assetId: el.assetId, x: 0, y: 0, w: el.w, h: el.h });
	if (el.label?.text) {
		const t = textBlock({
			text: el.label.text,
			rect: imageLabelRect(el),
			style: el.style,
			vAlign: "top",
			align: "center",
		});
		b.ops.push(t);
		b.extent.push(textExtent(t));
	}
	return finish(b, { x: 0, y: 0, w: el.w, h: el.h }, 1);
}

function buildFrame(el: FrameElement): Drawable {
	const b = newBuilder();
	const w = el.w;
	const h = el.h;
	const r = Math.min(4, w / 2, h / 2);
	const d = `M${f(r)} 0H${f(w - r)}Q${f(w)} 0 ${f(w)} ${f(r)}V${f(h - r)}Q${f(w)} ${f(h)} ${f(w - r)} ${f(h)}H${f(r)}Q0 ${f(h)} 0 ${f(h - r)}V${f(r)}Q0 0 ${f(r)} 0Z`;
	if (el.style.fill !== "transparent") b.ops.push({ kind: "path", d, fill: el.style.fill });
	b.ops.push({
		kind: "path",
		d,
		stroke: el.style.stroke,
		width: Math.max(1, Math.min(el.style.strokeWidth, 2)),
		cap: "round",
	});
	if (el.name) {
		const size = 14;
		const t = textBlock({
			text: el.name,
			rect: { x: 0, y: -size * LINE_HEIGHT - 6, w, h: size * LINE_HEIGHT },
			style: { ...el.style, fontFamily: "sans" },
			size,
			color: withAlpha(el.style.textColor, 0.7),
			align: "left",
			vAlign: "top",
			noWrap: true,
		});
		b.ops.push(t);
		b.extent.push(textExtent(t));
	}
	return finish(b, { x: 0, y: 0, w, h }, 2);
}

function truncate(text: string, maxWidth: number, font: string): string {
	if (textWidth(text, font) <= maxWidth) return text;
	let lo = 0;
	let hi = text.length;
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (textWidth(`${text.slice(0, mid)}…`, font) <= maxWidth) lo = mid;
		else hi = mid - 1;
	}
	return `${text.slice(0, lo)}…`;
}

function buildTable(el: TableElement): Drawable {
	const b = newBuilder();
	const { style, w, h } = el;
	const rowH = Math.max(1, h - TABLE_HEADER_H) / Math.max(1, el.columns.length);
	// Body and border (sketchy per style), then header tint and separators on top.
	emitPath(b, { d: rectPath(0, 0, w, h), style, seed: seedFor(el.id), fillable: true });
	b.ops.push({ kind: "path", d: rectPath(0, 0, w, TABLE_HEADER_H), fill: withAlpha(style.stroke, 0.14) });
	b.ops.push({ kind: "path", d: `M0 ${TABLE_HEADER_H}H${f(w)}`, stroke: style.stroke, width: 1.25, cap: "butt" });
	for (let i = 1; i < el.columns.length; i++) {
		const y = TABLE_HEADER_H + i * rowH;
		b.ops.push({ kind: "path", d: `M0 ${f(y)}H${f(w)}`, stroke: withAlpha(style.stroke, 0.18), width: 1, cap: "butt" });
	}

	const title = el.schema ? `${el.schema}.${el.name}` : el.name;
	const titleSize = style.fontSize;
	b.ops.push(
		textBlock({
			text: truncate(title, w - 20, fontString(style.fontFamily, titleSize, 700)),
			rect: { x: 10, y: 0, w: w - 20, h: TABLE_HEADER_H },
			style,
			size: titleSize,
			weight: 700,
			align: "left",
			vAlign: "middle",
			noWrap: true,
		}),
	);

	const size = Math.max(10, Math.min(style.fontSize - 2, rowH - 8));
	const muted = withAlpha(style.textColor, 0.6);
	const keyed = el.columns.some((c) => c.key);
	const nameX = keyed ? 38 : 10;
	const typeW = Math.max(40, w * 0.35);
	const nameFont = fontString(style.fontFamily, size);
	el.columns.forEach((col, i) => {
		const rect = { x: 0, y: TABLE_HEADER_H + i * rowH, w, h: rowH };
		if (col.key) {
			b.ops.push(
				textBlock({
					text: col.key === "pk" ? "PK" : col.key === "fk" ? "FK" : "PK FK",
					rect: { ...rect, x: 8, w: 28 },
					style,
					size: Math.max(8, size - 4),
					weight: 700,
					color: muted,
					align: "left",
					vAlign: "middle",
					noWrap: true,
				}),
			);
		}
		const nameMax = w - nameX - 10 - (col.dataType ? typeW : 0);
		b.ops.push(
			textBlock({
				text: truncate(col.name, nameMax, nameFont),
				rect: { ...rect, x: nameX, w: nameMax },
				style,
				size,
				weight: col.key === "pk" || col.key === "pk-fk" ? 700 : 400,
				align: "left",
				vAlign: "middle",
				noWrap: true,
			}),
		);
		if (col.dataType) {
			b.ops.push(
				textBlock({
					text: truncate(col.dataType, typeW - 10, nameFont),
					rect: { ...rect, x: w - typeW - 10, w: typeW },
					style,
					size,
					color: muted,
					align: "right",
					vAlign: "middle",
					noWrap: true,
				}),
			);
		}
	});
	return finish(b, { x: 0, y: 0, w, h }, strokePad(style));
}

function emitHead(
	b: Builder,
	el: ConnectorElement,
	path: readonly Pt[],
	atEnd: boolean,
	head: ConnectorElement["endHead"],
): void {
	const { tip, back } = headBack(path, atEnd);
	const size = headSize(el.style.strokeWidth);
	const seed = seedFor(el.id) + (atEnd ? 7 : 3);
	for (const shape of headShapes(head, tip, back, size)) {
		if (shape.fill !== "none") {
			b.ops.push({ kind: "path", d: shape.d, fill: shape.fill === "bg" ? BACKGROUND : el.style.stroke });
		}
		emitPath(b, {
			d: shape.d,
			style: { ...el.style, strokeStyle: "solid", fill: "transparent", fillStyle: "none" },
			seed,
			fillable: false,
			roughScale: 0.4,
		});
	}
	b.extent.push({ x: tip[0] - size * 1.6, y: tip[1] - size * 1.6, w: size * 3.2, h: size * 3.2 });
}

function buildConnector(el: ConnectorElement): Drawable {
	const b = newBuilder();
	const { style } = el;
	const path = sampleConnector(el.points, el.routing);
	emitPath(b, {
		d: connectorPathD(el.points, el.routing, style.radius),
		style,
		seed: seedFor(el.id),
		fillable: false,
	});
	if (el.startHead !== "none") emitHead(b, el, path, false, el.startHead);
	if (el.endHead !== "none") emitHead(b, el, path, true, el.endHead);
	if (el.label?.text) {
		const layout = layoutText(el.label.text, { family: style.fontFamily, size: style.fontSize, wrapWidth: 200 });
		const { point, tangent } = pointAlong(path, 0.5);
		let n: Pt = [-tangent[1], tangent[0]];
		if (n[1] > 0 || (n[1] === 0 && n[0] > 0)) n = [-n[0], -n[1]];
		const pos = el.label.position ?? "center";
		const off = pos === "center" ? 0 : (pos === "above" ? 1 : -1) * (layout.height / 2 + 6);
		const cx = point[0] + n[0] * off;
		const cy = point[1] + n[1] * off;
		const t = textBlock({
			text: el.label.text,
			rect: { x: cx - 100, y: cy - layout.height / 2, w: 200, h: layout.height },
			style,
			align: "center",
			vAlign: "top",
		});
		const box = textExtent(t);
		if (pos === "center")
			b.ops.push({ kind: "path", d: rectPath(box.x - 4, box.y - 1, box.w + 8, box.h + 2), fill: BACKGROUND });
		b.ops.push(t);
		b.extent.push({ x: box.x - 4, y: box.y - 1, w: box.w + 8, h: box.h + 2 });
	}
	const pb = boundsOfPoints(el.points);
	return finish(b, pb, strokePad(style));
}

/** Build the drawable for any element. Pure: same element and font state give the same result. */
export function buildDrawable(el: Element): Drawable {
	const drawable = buildBase(el);
	return el.link ? withLinkBadge(el, drawable) : drawable;
}

function buildBase(el: Element): Drawable {
	switch (el.type) {
		case "shape":
			return buildShape(el);
		case "text":
			return buildText(el);
		case "connector":
			return buildConnector(el);
		case "freedraw":
			return buildFreedraw(el);
		case "image":
			return buildImage(el);
		case "frame":
			return buildFrame(el);
		case "table":
			return buildTable(el);
	}
}

/** A small round "open link" button on the element's top-right corner; clicking it follows the link. */
function withLinkBadge(el: Element, base: Drawable): Drawable {
	const r = linkBadgeRect(el);
	const k = r.w / 20;
	const at = (x: number, y: number) => `${f(r.x + x * k)} ${f(r.y + y * k)}`;
	const half = r.w / 2;
	const ops: DrawOp[] = [
		{
			kind: "path",
			d: `M${f(r.x)} ${f(r.y + half)}A${f(half)} ${f(half)} 0 1 0 ${f(r.x + r.w)} ${f(r.y + half)}A${f(half)} ${f(half)} 0 1 0 ${f(r.x)} ${f(r.y + half)}Z`,
			fill: "#ffffff",
			stroke: "#5b6cff",
			width: 1.5 * k,
		},
		{
			kind: "path",
			d: `M${at(8, 6.5)}H${f(r.x + 5.5 * k)}V${f(r.y + 14.5 * k)}H${f(r.x + 13.5 * k)}V${f(r.y + 12 * k)}M${at(9, 11)}L${at(14.5, 5.5)}M${at(11, 5.5)}H${f(r.x + 14.5 * k)}V${f(r.y + 9 * k)}`,
			stroke: "#5b6cff",
			width: 1.4 * k,
			cap: "round",
		},
	];
	const x = Math.min(base.bounds.x, r.x - 1);
	const y = Math.min(base.bounds.y, r.y - 1);
	const right = Math.max(base.bounds.x + base.bounds.w, r.x + r.w + 1);
	const bottom = Math.max(base.bounds.y + base.bounds.h, r.y + r.h + 1);
	return { ...base, ops: [...base.ops, ...ops], bounds: { x, y, w: right - x, h: bottom - y } };
}

/** Fields that move or tag an element without changing what it looks like in local space. */
const PLACEMENT_KEYS: Record<string, true> = {
	x: true,
	y: true,
	angle: true,
	version: true,
	frameId: true,
	groupIds: true,
	locked: true,
	data: true,
};

/** True when two versions of an element differ only in placement, so their drawables are interchangeable. */
function sameLocalLook(a: Element, b: Element): boolean {
	const ka = Object.keys(a);
	if (ka.length !== Object.keys(b).length) return false;
	for (const k of ka) {
		if (PLACEMENT_KEYS[k]) continue;
		if (Reflect.get(a, k) !== Reflect.get(b, k)) return false;
	}
	return true;
}

/**
 * Drawables memoised per element id. A new version reuses the previous drawable when only its
 * placement changed (drags, rotations, nudges), which also keeps its raster cache entry valid.
 * `fontRev` invalidates everything when the hand font arrives and text layout changes.
 */
export class DrawableCache {
	private readonly map = new Map<Id, { el: Element; fontRev: number; drawable: Drawable }>();
	fontRev = 0;

	get(el: Element): Drawable {
		const hit = this.map.get(el.id);
		if (hit && hit.fontRev === this.fontRev) {
			if (hit.el === el || hit.el.version === el.version) return hit.drawable;
			if (sameLocalLook(hit.el, el)) {
				hit.el = el;
				return hit.drawable;
			}
		}
		const drawable = buildDrawable(el);
		this.map.set(el.id, { el, fontRev: this.fontRev, drawable });
		return drawable;
	}

	delete(id: Id): void {
		this.map.delete(id);
	}

	/** Drops the drawables of `previous` elements that are not in `next`: previews get a fresh id on every update and would otherwise pile up. */
	discardReplaced(previous: readonly Element[], next: readonly Element[]): void {
		for (const el of previous) {
			if (!next.some((n) => n.id === el.id)) this.map.delete(el.id);
		}
	}

	clear(): void {
		this.map.clear();
	}

	get size(): number {
		return this.map.size;
	}
}
