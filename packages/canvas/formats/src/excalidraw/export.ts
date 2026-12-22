/**
 * Mewdraw scene -> Excalidraw file (`.excalidraw`, `excalidraw/clipboard`).
 *
 * Mapping summary (details and known losses are in the package README table):
 * - rectangle/ellipse/diamond shapes -> same-named elements, labels as bound text.
 * - triangle/parallelogram/hexagon/cylinder/document/cloud/note -> an invisible rectangle (carries id, label,
 *   bindings) plus a closed filled `line` polygon, all in one synthetic group.
 * - tables -> grouped rectangles and text; the full-box rectangle keeps the table id so arrows bind to it.
 * - connectors -> `arrow` (or `line` when nothing is bound and there are no heads), elbow -> `elbowed`.
 * - the original element is stored in `customData.mewdraw` so re-importing an untouched export is exact.
 */
import {
	type ConnectorElement,
	type Element,
	type FrameElement,
	type FreedrawElement,
	type ImageElement,
	type Scene,
	type ShapeElement,
	type Style,
	type TableElement,
	type TextElement,
	type Vec2,
	unrotatedBox,
} from "@opal/canvas-model";
import { packElement } from "../common/scene";
import { type Pt, orthogonalize, rotatePoint as rotateAround } from "../common/geometry";
import { fractionalIndices } from "../util/fractional-index";
import { hashInt31 } from "../util/bytes";
import { assetDataUrl } from "../util/image";
import { LINE_HEIGHT, measureText, wrapText } from "../util/text";
import {
	FONT_IDS,
	HEAD_TO_EXCALIDRAW,
	type MewdrawPayload,
	compositeSignature,
	shapeDetails,
	shapeOutline,
} from "./shared";
import {
	EXCALIDRAW_SOURCE,
	type ExcalidrawBinaryFile,
	type ExcalidrawBinding,
	type ExcalidrawClipboard,
	type ExcalidrawElement,
	type ExcalidrawFile,
} from "./types";

export interface ToExcalidrawOptions {
	/** Store each original element in `customData.mewdraw` so a later import is lossless. Default true. */
	exact?: boolean;
}

/** TABLE_HEADER_H in packages/canvas/render/src/geometry.ts; header height of a table element. */
const TABLE_HEADER_H = 34;
const BOUND_PADDING = 5;

interface Ctx {
	exact: boolean;
	byId: Map<string, Element>;
	frameIds: Set<string>;
	scene: Scene;
	out: ExcalidrawElement[];
	files: Record<string, ExcalidrawBinaryFile>;
	/** Arrows bound to each exported element, filled while connectors are exported. */
	arrows: Map<string, { id: string; type: "arrow" }[]>;
}

interface Meta {
	groupIds: string[];
	frameId: string | null;
	locked: boolean;
	version: number;
	link: string | null;
}

function metaOf(el: Element, ctx: Ctx, extraGroup?: string): Meta {
	return {
		groupIds: extraGroup ? [extraGroup, ...el.groupIds] : [...el.groupIds],
		frameId: el.type !== "frame" && el.frameId && ctx.frameIds.has(el.frameId) ? el.frameId : null,
		locked: el.locked,
		version: el.version,
		link: el.link ?? null,
	};
}

function styleProps(s: Style) {
	const none = s.fillStyle === "none";
	return {
		strokeColor: s.stroke,
		backgroundColor: none ? "transparent" : s.fill,
		fillStyle: none ? "solid" : s.fillStyle,
		strokeWidth: s.strokeWidth,
		strokeStyle: s.strokeStyle,
		roughness: s.roughness,
		opacity: Math.round(s.opacity * 100),
	};
}

function makeBase(
	id: string,
	type: string,
	box: { x: number; y: number; w: number; h: number; angle: number },
	style: Style,
	meta: Meta,
): ExcalidrawElement {
	return {
		id,
		type,
		x: box.x,
		y: box.y,
		width: box.w,
		height: box.h,
		angle: box.angle,
		...styleProps(style),
		groupIds: meta.groupIds,
		frameId: meta.frameId,
		index: null,
		roundness: null,
		seed: hashInt31(id),
		version: meta.version,
		versionNonce: hashInt31(id, meta.version),
		isDeleted: false,
		boundElements: null,
		updated: 1,
		link: meta.link,
		locked: meta.locked,
	};
}

function setPayload(e: ExcalidrawElement, payload: Omit<MewdrawPayload, "v">): void {
	e.customData = { ...e.customData, mewdraw: { v: 1, ...payload } };
}

/** Re-apply Excalidraw fields that were preserved in `data.excalidraw` when the element was imported from Excalidraw. */
function applyPreserved(e: ExcalidrawElement, el: Element): void {
	const kept = el.data?.excalidraw;
	if (typeof kept !== "object" || kept === null) return;
	const k = kept as Record<string, unknown>;
	if (typeof k.seed === "number") e.seed = k.seed;
	if (e.type === "text") {
		if (typeof k.lineHeight === "number") e.lineHeight = k.lineHeight;
		if (typeof k.fontFamily === "number" && "fontFamily" in e) {
			const keep = k.fontFamily;
			const canonical = Object.entries(FONT_IDS).find(([, id]) => id === e.fontFamily)?.[0];
			if (canonical === undefined || canonical === el.style.fontFamily) e.fontFamily = keep;
		}
	}
	const extra = k.extra;
	if (typeof extra === "object" && extra !== null) {
		for (const [key, value] of Object.entries(extra)) {
			if (key === "customData") e.customData = { ...(value as Record<string, unknown>), ...e.customData };
			else if (!(key in e) || e[key] === null) e[key] = value;
		}
	}
}

type ContainerKind = "rectangle" | "ellipse" | "diamond";

function boundTextMaxWidth(kind: ContainerKind, width: number): number {
	const inner =
		kind === "ellipse" ? Math.round((width / 2) * Math.SQRT2) : kind === "diamond" ? Math.round(width / 2) : width;
	return Math.max(1, inner - BOUND_PADDING * 2);
}

/** Port of Excalidraw's bound-text placement (packages/element/src/textElement.ts getContainerCoords / getBoundTextElementPosition). */
function boundTextPosition(
	container: ExcalidrawElement,
	kind: ContainerKind,
	w: number,
	h: number,
	align: string,
	valign: string,
): Pt {
	let left = container.x + BOUND_PADDING;
	let top = container.y + BOUND_PADDING;
	if (kind === "ellipse") {
		left += (container.width / 2) * (1 - Math.SQRT2 / 2);
		top += (container.height / 2) * (1 - Math.SQRT2 / 2);
	} else if (kind === "diamond") {
		left += container.width / 4;
		top += container.height / 4;
	}
	const x =
		align === "left"
			? left
			: align === "right"
				? container.x + container.width - w - BOUND_PADDING
				: container.x + (container.width - w) / 2;
	const y =
		valign === "top"
			? top
			: valign === "bottom"
				? container.y + container.height - h - BOUND_PADDING
				: container.y + (container.height - h) / 2;
	const cx = container.x + container.width / 2;
	const cy = container.y + container.height / 2;
	const [rx, ry] = rotateAround(cx, cy, x + w / 2, y + h / 2, container.angle);
	return [rx - w / 2, ry - h / 2];
}

interface TextSpec {
	id: string;
	raw: string;
	shown: string;
	x: number;
	y: number;
	width: number;
	height: number;
	angle: number;
	style: Style;
	containerId: string | null;
	autoResize: boolean;
	meta: Meta;
}

function makeText(spec: TextSpec): ExcalidrawElement {
	const e = makeBase(
		spec.id,
		"text",
		{ x: spec.x, y: spec.y, w: spec.width, h: spec.height, angle: spec.angle },
		spec.style,
		spec.meta,
	);
	e.strokeColor = spec.style.textColor;
	e.backgroundColor = "transparent";
	e.fillStyle = "solid";
	e.fontSize = spec.style.fontSize;
	e.fontFamily = FONT_IDS[spec.style.fontFamily];
	e.text = spec.shown;
	e.originalText = spec.raw;
	e.textAlign = spec.style.textAlign;
	e.verticalAlign = spec.style.verticalAlign;
	e.containerId = spec.containerId;
	e.autoResize = spec.autoResize;
	e.lineHeight = LINE_HEIGHT;
	return e;
}

/** Text bound to a rectangle/ellipse/diamond container. The container's `boundElements` gains the text reference. */
function addBoundLabel(
	ctx: Ctx,
	container: ExcalidrawElement,
	kind: ContainerKind,
	text: string,
	style: Style,
	textId: string,
): ExcalidrawElement {
	const shown = wrapText(text, boundTextMaxWidth(kind, container.width), style.fontFamily, style.fontSize);
	const m = measureText(shown, style.fontFamily, style.fontSize);
	const [x, y] = boundTextPosition(container, kind, m.width, m.height, style.textAlign, style.verticalAlign);
	const t = makeText({
		id: textId,
		raw: text,
		shown,
		x,
		y,
		width: m.width,
		height: m.height,
		angle: container.angle,
		style,
		containerId: container.id,
		autoResize: true,
		meta: {
			groupIds: container.groupIds,
			frameId: container.frameId,
			locked: container.locked,
			version: container.version,
			link: null,
		},
	});
	container.boundElements = [...(container.boundElements ?? []), { id: textId, type: "text" }];
	ctx.out.push(t);
	return t;
}

/** Unbound text next to or over an element (image captions, `above`/`below` labels). */
function addFreeLabel(
	ctx: Ctx,
	owner: ExcalidrawElement,
	text: string,
	position: "center" | "above" | "below",
	style: Style,
	textId: string,
	payloadOf: string,
): ExcalidrawElement {
	const shown = wrapText(text, Math.max(owner.width, 120), style.fontFamily, style.fontSize);
	const m = measureText(shown, style.fontFamily, style.fontSize);
	const cx = owner.x + owner.width / 2;
	const gap = 6;
	const cy =
		position === "above"
			? owner.y - gap - m.height / 2
			: position === "below"
				? owner.y + owner.height + gap + m.height / 2
				: owner.y + owner.height / 2;
	const [rx, ry] = rotateAround(owner.x + owner.width / 2, owner.y + owner.height / 2, cx, cy, owner.angle);
	const t = makeText({
		id: textId,
		raw: text,
		shown,
		x: rx - m.width / 2,
		y: ry - m.height / 2,
		width: m.width,
		height: m.height,
		angle: owner.angle,
		style: { ...style, textAlign: "center" },
		containerId: null,
		autoResize: true,
		meta: {
			groupIds: owner.groupIds,
			frameId: owner.frameId,
			locked: owner.locked,
			version: owner.version,
			link: null,
		},
	});
	setPayload(t, { part: "label", of: payloadOf, raw: text });
	ctx.out.push(t);
	return t;
}

function finish(ctx: Ctx, el: Element, main: ExcalidrawElement, startIndex: number, group?: string): void {
	applyPreserved(main, el);
	if (!ctx.exact) return;
	const related = ctx.out.slice(startIndex + 1);
	setPayload(main, { o: packElement(el), s: compositeSignature(main, related), ...(group ? { g: group } : {}) });
}

function exportShape(el: ShapeElement, ctx: Ctx): void {
	const start = ctx.out.length;
	const label = el.label && el.label.text !== "" ? el.label : undefined;
	const box = { x: el.x, y: el.y, w: el.w, h: el.h, angle: el.angle };
	if (el.shape === "rectangle" || el.shape === "ellipse" || el.shape === "diamond") {
		const e = makeBase(el.id, el.shape, box, el.style, metaOf(el, ctx));
		if (el.style.radius > 0) {
			if (el.shape === "rectangle") e.roundness = { type: 3, value: el.style.radius };
			else if (el.shape === "diamond") e.roundness = { type: 2 };
		}
		ctx.out.push(e);
		if (label && (label.position ?? "center") === "center")
			addBoundLabel(ctx, e, el.shape, label.text, el.style, `${el.id}:t`);
		else if (label) addFreeLabel(ctx, e, label.text, label.position ?? "center", el.style, `${el.id}:t`, el.id);
		finish(ctx, el, e, start);
		return;
	}

	// Kinds Excalidraw lacks: invisible rectangle proxy + filled polygon + detail lines, grouped.
	const group = `${el.id}:g`;
	const meta = metaOf(el, ctx, group);
	const proxy = makeBase(el.id, "rectangle", box, el.style, meta);
	proxy.strokeColor = "transparent";
	proxy.backgroundColor = "transparent";
	proxy.fillStyle = "solid";
	ctx.out.push(proxy);

	const outline = shapeOutline(el.shape, el.w, el.h);
	const first = outline[0]!;
	const line = makeBase(
		`${el.id}:o`,
		"line",
		{ x: el.x + first[0], y: el.y + first[1], w: el.w, h: el.h, angle: el.angle },
		el.style,
		meta,
	);
	line.points = outline.map(([px, py]) => [px - first[0], py - first[1]]);
	line.polygon = true;
	line.startBinding = null;
	line.endBinding = null;
	line.startArrowhead = null;
	line.endArrowhead = null;
	setPayload(line, { part: "detail", of: el.id });
	ctx.out.push(line);

	shapeDetails(el.shape, el.w, el.h).forEach((poly, i) => {
		const p0 = poly[0]!;
		const detail = makeBase(
			`${el.id}:d${i}`,
			"line",
			{ x: el.x + p0[0], y: el.y + p0[1], w: el.w, h: el.h, angle: el.angle },
			{ ...el.style, fill: "transparent", fillStyle: "none" },
			meta,
		);
		detail.points = poly.map(([px, py]) => [px - p0[0], py - p0[1]]);
		detail.width = Math.max(...poly.map((p) => p[0])) - Math.min(...poly.map((p) => p[0]));
		detail.height = Math.max(...poly.map((p) => p[1])) - Math.min(...poly.map((p) => p[1]));
		detail.polygon = false;
		detail.startBinding = null;
		detail.endBinding = null;
		detail.startArrowhead = null;
		detail.endArrowhead = null;
		setPayload(detail, { part: "detail", of: el.id });
		ctx.out.push(detail);
	});

	if (label && (label.position ?? "center") === "center")
		addBoundLabel(ctx, proxy, "rectangle", label.text, el.style, `${el.id}:t`);
	else if (label) addFreeLabel(ctx, proxy, label.text, label.position ?? "center", el.style, `${el.id}:t`, el.id);
	finish(ctx, el, proxy, start, group);
}

function exportText(el: TextElement, ctx: Ctx): void {
	const start = ctx.out.length;
	const s = el.style;
	let shown = el.text;
	let width: number;
	let x = el.x;
	if (el.autoSize) {
		const m = measureText(el.text, s.fontFamily, s.fontSize);
		width = m.width;
		// Keep the visual anchor of the text when the estimated width differs from the model's.
		x += (el.w - width) * (s.textAlign === "left" ? 0 : s.textAlign === "center" ? 0.5 : 1);
	} else {
		shown = wrapText(el.text, el.w, s.fontFamily, s.fontSize);
		width = el.w;
	}
	const lines = shown.split("\n").length;
	const e = makeText({
		id: el.id,
		raw: el.text,
		shown,
		x,
		y: el.y,
		width,
		height: lines * s.fontSize * LINE_HEIGHT,
		angle: el.angle,
		style: s,
		containerId: null,
		autoResize: el.autoSize,
		meta: metaOf(el, ctx),
	});
	ctx.out.push(e);
	finish(ctx, el, e, start);
}

function midpointOf(pts: readonly Pt[]): Pt {
	let total = 0;
	for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
	let walk = total / 2;
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
		if (len >= walk && len > 0) {
			const t = walk / len;
			return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
		}
		walk -= len;
	}
	return pts[0]!;
}

/** Excalidraw never stores a fixed point of exactly 0.5 (binding.ts normalizeFixedPoint). */
function nudgeHalf(v: number): number {
	return Math.abs(v - 0.5) < 0.0001 ? 0.5001 : v;
}

function endpointBinding(ctx: Ctx, binding: ConnectorElement["start"], endpoint: Pt): ExcalidrawBinding | null {
	if (!binding) return null;
	const target = ctx.byId.get(binding.elementId);
	if (!target || target.type === "connector" || target.type === "freedraw") return null;
	let fx: number;
	let fy: number;
	if (binding.anchor) {
		[fx, fy] = binding.anchor;
	} else {
		// Floating binding: aim at where the endpoint currently sits relative to the target box.
		const cx = target.x + target.w / 2;
		const cy = target.y + target.h / 2;
		const [lx, ly] = rotateAround(cx, cy, endpoint[0], endpoint[1], -target.angle);
		fx = target.w > 0 ? (lx - target.x) / target.w : 0.5;
		fy = target.h > 0 ? (ly - target.y) / target.h : 0.5;
	}
	return {
		elementId: binding.elementId,
		fixedPoint: [nudgeHalf(fx), nudgeHalf(fy)],
		mode: "orbit",
		focus: 0,
		gap: binding.gap,
	};
}

function preservedBinding(el: ConnectorElement, side: "startBinding" | "endBinding"): Record<string, unknown> {
	const kept = el.data?.excalidraw;
	if (typeof kept !== "object" || kept === null) return {};
	const raw = (kept as Record<string, unknown>)[side];
	return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}

function exportConnector(el: ConnectorElement, ctx: Ctx): void {
	const start = ctx.out.length;
	let pts: Pt[] = el.points.map((p): Pt => [p[0], p[1]]);
	if (el.routing === "elbow") pts = orthogonalize(pts);
	const xs = pts.map((p) => p[0]);
	const ys = pts.map((p) => p[1]);
	const width = Math.max(...xs) - Math.min(...xs);
	const height = Math.max(...ys) - Math.min(...ys);
	const startPoint: Pt = [el.x + pts[0]![0], el.y + pts[0]![1]];
	const endPoint: Pt = [el.x + pts[pts.length - 1]![0], el.y + pts[pts.length - 1]![1]];
	const startBinding = endpointBinding(ctx, el.start, startPoint);
	const endBinding = endpointBinding(ctx, el.end, endPoint);
	const isLine =
		!startBinding && !endBinding && el.startHead === "none" && el.endHead === "none" && el.routing !== "elbow";

	const e = makeBase(
		el.id,
		isLine ? "line" : "arrow",
		{ x: el.x, y: el.y, w: width, h: height, angle: 0 },
		el.style,
		metaOf(el, ctx),
	);
	e.backgroundColor = "transparent";
	e.roundness = el.routing === "curved" ? { type: 2 } : null;
	e.points = pts;
	e.startBinding = startBinding ? { ...preservedBinding(el, "startBinding"), ...startBinding } : null;
	e.endBinding = endBinding ? { ...preservedBinding(el, "endBinding"), ...endBinding } : null;
	e.startArrowhead = HEAD_TO_EXCALIDRAW[el.startHead];
	e.endArrowhead = HEAD_TO_EXCALIDRAW[el.endHead];
	if (isLine) {
		e.polygon = false;
	} else {
		e.elbowed = el.routing === "elbow";
		if (el.routing === "elbow") {
			e.fixedSegments = null;
			e.startIsSpecial = null;
			e.endIsSpecial = null;
		}
	}
	ctx.out.push(e);

	for (const binding of [startBinding, endBinding]) {
		if (!binding) continue;
		const list = ctx.arrows.get(binding.elementId) ?? [];
		list.push({ id: el.id, type: "arrow" });
		ctx.arrows.set(binding.elementId, list);
	}

	if (el.label && el.label.text !== "") {
		const shown = wrapText(
			el.label.text,
			Math.max(0.7 * width, el.style.fontSize * 11),
			el.style.fontFamily,
			el.style.fontSize,
		);
		const m = measureText(shown, el.style.fontFamily, el.style.fontSize);
		const abs = pts.map((p): Pt => [el.x + p[0], el.y + p[1]]);
		const [mx, my] = midpointOf(abs);
		const t = makeText({
			id: `${el.id}:t`,
			raw: el.label.text,
			shown,
			x: mx - m.width / 2,
			y: my - m.height / 2,
			width: m.width,
			height: m.height,
			angle: 0,
			style: { ...el.style, textAlign: "center", verticalAlign: "middle" },
			containerId: el.id,
			autoResize: true,
			meta: { groupIds: e.groupIds, frameId: e.frameId, locked: e.locked, version: e.version, link: null },
		});
		ctx.out.push(t);
		e.boundElements = [{ id: t.id, type: "text" }];
	}
	finish(ctx, el, e, start);
}

function exportFreedraw(el: FreedrawElement, ctx: Ctx): void {
	const start = ctx.out.length;
	const pts = el.points;
	const first = pts[0] ?? ([0, 0] as Vec2);
	const rel: Pt[] = pts.map((p): Pt => [p[0] - first[0], p[1] - first[1]]);
	const box = unrotatedBox(el);
	const e = makeBase(
		el.id,
		"freedraw",
		{ x: el.x + first[0], y: el.y + first[1], w: box.w, h: box.h, angle: el.angle },
		el.style,
		metaOf(el, ctx),
	);
	e.backgroundColor = "transparent";
	e.points = rel;
	e.pressures = el.pressures.length === rel.length ? [...el.pressures] : [];
	e.simulatePressure = e.pressures.length === 0;
	ctx.out.push(e);
	finish(ctx, el, e, start);
}

function exportImage(el: ImageElement, ctx: Ctx): void {
	const asset = ctx.scene.assets[el.assetId];
	if (!asset) return;
	const start = ctx.out.length;
	ctx.files[asset.id] = { mimeType: asset.mime, id: asset.id, dataURL: assetDataUrl(asset), created: 1 };
	const e = makeBase(
		el.id,
		"image",
		{ x: el.x, y: el.y, w: el.w, h: el.h, angle: el.angle },
		el.style,
		metaOf(el, ctx),
	);
	e.backgroundColor = "transparent";
	e.fileId = asset.id;
	e.status = "saved";
	e.scale = [1, 1];
	e.crop = null;
	ctx.out.push(e);
	if (el.label && el.label.text !== "")
		addFreeLabel(ctx, e, el.label.text, el.label.position ?? "below", el.style, `${el.id}:t`, el.id);
	finish(ctx, el, e, start);
}

function exportFrame(el: FrameElement, ctx: Ctx): void {
	const start = ctx.out.length;
	const e = makeBase(
		el.id,
		"frame",
		{ x: el.x, y: el.y, w: el.w, h: el.h, angle: el.angle },
		el.style,
		metaOf(el, ctx),
	);
	e.name = el.name === "" ? null : el.name;
	ctx.out.push(e);
	finish(ctx, el, e, start);
}

function tableRowText(col: TableElement["columns"][number]): string {
	const badge = col.key === "pk" ? "PK " : col.key === "fk" ? "FK " : col.key === "pk-fk" ? "PK FK " : "";
	return `${badge}${col.name}`;
}

function exportTable(el: TableElement, ctx: Ctx): void {
	const start = ctx.out.length;
	const group = `${el.id}:g`;
	const meta = metaOf(el, ctx, group);
	const s = el.style;
	const main = makeBase(el.id, "rectangle", { x: el.x, y: el.y, w: el.w, h: el.h, angle: el.angle }, s, meta);
	if (s.radius > 0) main.roundness = { type: 3, value: s.radius };
	ctx.out.push(main);

	const headerFill = /^#[0-9a-fA-F]{6}$/.test(s.stroke) ? `${s.stroke}24` : "#e9ecef";
	const header = makeBase(
		`${el.id}:h`,
		"rectangle",
		{ x: el.x, y: el.y, w: el.w, h: TABLE_HEADER_H, angle: el.angle },
		{ ...s, fill: headerFill, fillStyle: "solid" },
		meta,
	);
	setPayload(header, { part: "table", of: el.id });
	ctx.out.push(header);
	const title = el.schema ? `${el.schema}.${el.name}` : el.name;
	if (title !== "") {
		const t = addBoundLabel(
			ctx,
			header,
			"rectangle",
			title,
			{ ...s, textAlign: "center", verticalAlign: "middle", fontSize: s.fontSize },
			`${el.id}:ht`,
		);
		setPayload(t, { part: "table", of: el.id });
	}

	const rowH = Math.max(1, el.h - TABLE_HEADER_H) / Math.max(1, el.columns.length);
	el.columns.forEach((col, i) => {
		const rowBox = { x: el.x, y: el.y + TABLE_HEADER_H + i * rowH, w: el.w, h: rowH, angle: 0 };
		// Rows are positioned unrotated, then rotated around the table centre like every other part.
		const [cx, cy] = rotateAround(
			el.x + el.w / 2,
			el.y + el.h / 2,
			rowBox.x + rowBox.w / 2,
			rowBox.y + rowBox.h / 2,
			el.angle,
		);
		const row = makeBase(
			`${el.id}:r${i}`,
			"rectangle",
			{ x: cx - rowBox.w / 2, y: cy - rowBox.h / 2, w: rowBox.w, h: rowBox.h, angle: el.angle },
			{ ...s, fill: "transparent", fillStyle: "none" },
			meta,
		);
		setPayload(row, { part: "table", of: el.id });
		ctx.out.push(row);
		const t = addBoundLabel(
			ctx,
			row,
			"rectangle",
			tableRowText(col),
			{ ...s, textAlign: "left", verticalAlign: "middle" },
			`${el.id}:rt${i}`,
		);
		setPayload(t, { part: "table", of: el.id });
		if (col.dataType) {
			const ty = addFreeLabel(
				ctx,
				row,
				col.dataType,
				"center",
				{ ...s, textAlign: "right", textColor: s.textColor },
				`${el.id}:ty${i}`,
				el.id,
			);
			const m = measureText(col.dataType, s.fontFamily, s.fontSize);
			const [tx, tyy] = rotateAround(
				row.x + row.width / 2,
				row.y + row.height / 2,
				row.x + row.width - BOUND_PADDING * 2 - m.width / 2,
				row.y + row.height / 2,
				row.angle,
			);
			ty.x = tx - m.width / 2;
			ty.y = tyy - m.height / 2;
			ty.width = m.width;
			ty.height = m.height;
			ty.text = col.dataType;
			ty.originalText = col.dataType;
			setPayload(ty, { part: "table", of: el.id });
		}
	});
	finish(ctx, el, main, start, group);
}

/** Frames come after their children (Excalidraw clips children that precede the frame in the array); everything else keeps scene order. */
function orderForExport(elements: readonly Element[], frameIds: Set<string>): Element[] {
	const children = new Map<string, Element[]>();
	for (const el of elements) {
		if (el.type !== "frame" && el.frameId && frameIds.has(el.frameId)) {
			const list = children.get(el.frameId) ?? [];
			list.push(el);
			children.set(el.frameId, list);
		}
	}
	const out: Element[] = [];
	for (const el of elements) {
		if (el.type === "frame") out.push(...(children.get(el.id) ?? []), el);
		else if (!(el.frameId && frameIds.has(el.frameId))) out.push(el);
	}
	return out;
}

function exportElement(el: Element, ctx: Ctx): void {
	switch (el.type) {
		case "shape":
			return exportShape(el, ctx);
		case "text":
			return exportText(el, ctx);
		case "connector":
			return exportConnector(el, ctx);
		case "freedraw":
			return exportFreedraw(el, ctx);
		case "image":
			return exportImage(el, ctx);
		case "frame":
			return exportFrame(el, ctx);
		case "table":
			return exportTable(el, ctx);
	}
}

function build(
	scene: Scene,
	options: ToExcalidrawOptions,
): { elements: ExcalidrawElement[]; files: Record<string, ExcalidrawBinaryFile> } {
	const frameIds = new Set(scene.elements.filter((e) => e.type === "frame").map((e) => e.id));
	const ctx: Ctx = {
		exact: options.exact !== false,
		byId: new Map(scene.elements.map((e) => [e.id, e])),
		frameIds,
		scene,
		out: [],
		files: {},
		arrows: new Map(),
	};
	for (const el of orderForExport(scene.elements, frameIds)) exportElement(el, ctx);

	const exported = new Map(ctx.out.map((e) => [e.id, e]));
	for (const [targetId, refs] of ctx.arrows) {
		const target = exported.get(targetId);
		if (target) target.boundElements = [...(target.boundElements ?? []), ...refs];
	}
	const indices = fractionalIndices(ctx.out.length);
	ctx.out.forEach((e, i) => {
		e.index = indices[i]!;
	});
	return { elements: ctx.out, files: ctx.files };
}

export function toExcalidraw(scene: Scene, options: ToExcalidrawOptions = {}): ExcalidrawFile {
	const { elements, files } = build(scene, options);
	const grid = scene.settings.grid;
	return {
		type: "excalidraw",
		version: 2,
		source: EXCALIDRAW_SOURCE,
		elements,
		appState: {
			gridSize: grid ?? 20,
			gridStep: 5,
			gridModeEnabled: grid !== null,
			viewBackgroundColor: scene.settings.background,
		},
		files,
	};
}

/** Payload for the system clipboard type `application/vnd.excalidraw.clipboard+json` (packages/excalidraw/clipboard.ts:173). */
export function toExcalidrawClipboard(scene: Scene, options: ToExcalidrawOptions = {}): ExcalidrawClipboard {
	const { elements, files } = build(scene, options);
	return { type: "excalidraw/clipboard", elements, files };
}
