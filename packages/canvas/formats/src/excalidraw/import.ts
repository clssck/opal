/**
 * Excalidraw file / clipboard payload -> Mewdraw scene.
 *
 * Elements written by `toExcalidraw` carry `customData.mewdraw` with the original element and a signature.
 * When the signature still matches (nothing was edited in Excalidraw) the original is restored verbatim.
 * Otherwise, and for every element that came from Excalidraw itself, the element is converted field by field
 * and everything Mewdraw has no home for is kept in `data.excalidraw` (restored by `toExcalidraw`).
 */
import {
	type ConnectorElement,
	type Element,
	type FrameElement,
	type FreedrawElement,
	type ImageElement,
	type Label,
	type Scene,
	type ShapeElement,
	type ShapeKind,
	type Style,
	type TableElement,
	type TextElement,
	type Binding,
	type Vec2,
	DEFAULT_STYLE,
	createScene,
} from "@opal/canvas-model";
import { isObject, normalizeElement } from "../common/scene";
import { assetFromDataUrl } from "../util/image";
import { LINE_HEIGHT } from "../util/text";
import { FONT_IDS, compositeSignature, cornerRadius, fontFromId, headFromExcalidraw, readPayload } from "./shared";
import type { ExcalidrawBinaryFile, ExcalidrawBinding, ExcalidrawElement } from "./types";

export interface ExcalidrawData {
	elements: ExcalidrawElement[];
	files: Record<string, ExcalidrawBinaryFile>;
	appState: Record<string, unknown>;
}

const CLIPBOARD_TYPES = ["excalidraw", "excalidraw/clipboard", "excalidraw-api/clipboard"];

/** Accepts a `.excalidraw` document, an `excalidraw/clipboard` payload (object or JSON text) or a bare element array. */
export function parseExcalidraw(input: string | object): ExcalidrawData {
	let data: unknown = typeof input === "string" ? JSON.parse(input.replace(/^\uFEFF/, "")) : input;
	if (Array.isArray(data)) data = { elements: data };
	if (!isObject(data) || !Array.isArray(data.elements)) throw new Error("Not an Excalidraw scene");
	if (data.type !== undefined && !CLIPBOARD_TYPES.includes(data.type as string))
		throw new Error(`Unsupported Excalidraw payload type: ${JSON.stringify(data.type)}`);
	return {
		elements: (data.elements as unknown[]).filter(
			(e): e is ExcalidrawElement => isObject(e) && typeof e.id === "string" && typeof e.type === "string",
		),
		files: isObject(data.files) ? (data.files as Record<string, ExcalidrawBinaryFile>) : {},
		appState: isObject(data.appState) ? data.appState : {},
	};
}

export function fromExcalidraw(input: string | object): Scene {
	return importExcalidrawData(parseExcalidraw(input));
}

const CONSUMED: Record<string, true> = Object.fromEntries(
	[
		"id",
		"type",
		"x",
		"y",
		"width",
		"height",
		"angle",
		"strokeColor",
		"backgroundColor",
		"fillStyle",
		"strokeWidth",
		"strokeStyle",
		"roughness",
		"opacity",
		"groupIds",
		"frameId",
		"index",
		"roundness",
		"seed",
		"version",
		"versionNonce",
		"isDeleted",
		"boundElements",
		"updated",
		"created",
		"link",
		"locked",
		"customData",
		"points",
		"pressures",
		"text",
		"originalText",
		"fontSize",
		"fontFamily",
		"textAlign",
		"verticalAlign",
		"containerId",
		"autoResize",
		"lineHeight",
		"startBinding",
		"endBinding",
		"startArrowhead",
		"endArrowhead",
		"elbowed",
		"polygon",
		"fileId",
		"name",
		"simulatePressure",
		"status",
	].map((k) => [k, true] as const),
);

const NATIVE_CONTAINERS = ["rectangle", "ellipse", "diamond", "stickynote"];

function num(v: unknown, fallback: number): number {
	return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function clamp01(n: number): number {
	return Math.min(1, Math.max(0, n));
}

function convertStyle(e: ExcalidrawElement): Style {
	const transparent = e.backgroundColor === "transparent" || e.backgroundColor === "";
	const fillStyle =
		e.fillStyle === "hachure" || e.fillStyle === "cross-hatch" || e.fillStyle === "zigzag" ? e.fillStyle : "solid";
	const strokeStyle = e.strokeStyle === "dashed" || e.strokeStyle === "dotted" ? e.strokeStyle : "solid";
	const roughness = Math.min(2, Math.max(0, Math.round(num(e.roughness, 1)))) as 0 | 1 | 2;
	const style: Style = {
		...DEFAULT_STYLE,
		stroke: e.strokeColor || DEFAULT_STYLE.stroke,
		fill: transparent ? "transparent" : e.backgroundColor,
		fillStyle: transparent ? "none" : fillStyle,
		strokeWidth: num(e.strokeWidth, DEFAULT_STYLE.strokeWidth),
		strokeStyle,
		roughness,
		opacity: clamp01(num(e.opacity, 100) / 100),
		textColor: e.strokeColor || DEFAULT_STYLE.textColor,
	};
	return style;
}

function applyTextStyle(style: Style, t: ExcalidrawElement): Style {
	return {
		...style,
		fontFamily: fontFromId(t.fontFamily),
		fontSize: num(t.fontSize, DEFAULT_STYLE.fontSize),
		textColor: t.strokeColor || style.textColor,
		textAlign: t.textAlign === "left" || t.textAlign === "right" ? t.textAlign : "center",
		verticalAlign: t.verticalAlign === "top" || t.verticalAlign === "bottom" ? t.verticalAlign : "middle",
	};
}

function labelText(t: ExcalidrawElement): string {
	return typeof t.originalText === "string" ? t.originalText : (t.text ?? "");
}

/** Everything on an element that Mewdraw does not model, so `toExcalidraw` can put it back. */
function preservedData(e: ExcalidrawElement, previous?: Record<string, unknown>): Record<string, unknown> | undefined {
	const kept: Record<string, unknown> = {};
	if (typeof e.seed === "number") kept.seed = e.seed;
	if (e.type === "text") {
		if (typeof e.lineHeight === "number" && e.lineHeight !== LINE_HEIGHT) kept.lineHeight = e.lineHeight;
		if (typeof e.fontFamily === "number" && FONT_IDS[fontFromId(e.fontFamily)] !== e.fontFamily)
			kept.fontFamily = e.fontFamily;
	}
	for (const side of ["startBinding", "endBinding"] as const) {
		const b = e[side];
		if (b) {
			const { elementId: _id, fixedPoint: _fp, ...rest } = b;
			if (Object.keys(rest).length > 0) kept[side] = rest;
		}
	}
	const extra: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(e)) if (!CONSUMED[key]) extra[key] = value;
	if (isObject(e.customData)) {
		const { mewdraw: _m, ...custom } = e.customData;
		if (Object.keys(custom).length > 0) extra.customData = custom;
	}
	if (Object.keys(extra).length > 0) kept.extra = extra;
	const data = { ...previous, excalidraw: kept };
	return Object.keys(kept).length > 0 || previous ? data : undefined;
}

interface Related {
	/** Text bound to the element (its label). */
	label?: ExcalidrawElement;
	/** Auxiliary elements that carry `customData.mewdraw.part` with `of` = this element. */
	parts: ExcalidrawElement[];
}

interface Indexes {
	alive: ExcalidrawElement[];
	byId: Map<string, ExcalidrawElement>;
	related: Map<string, Related>;
	/** Excalidraw id of a part -> id of the element that owns it. */
	partOwner: Map<string, string>;
	/** Elements consumed as labels or parts; they never become scene elements themselves. */
	consumed: Set<string>;
}

function index(elements: ExcalidrawElement[]): Indexes {
	const alive = elements.filter((e) => !e.isDeleted && e.type !== "selection");
	const byId = new Map(alive.map((e) => [e.id, e]));
	const related = new Map<string, Related>();
	const partOwner = new Map<string, string>();
	const consumed = new Set<string>();
	const slot = (id: string): Related => {
		let r = related.get(id);
		if (!r) related.set(id, (r = { parts: [] }));
		return r;
	};
	// Excalidraw regenerates element and group ids when content is pasted or duplicated, but `customData` is copied
	// verbatim. A part therefore finds its owner by the original id stored in the owner's payload, preferring the
	// candidate that shares a group with the part (several pasted copies can carry the same original id).
	const carriers = new Map<string, ExcalidrawElement[]>();
	for (const e of alive) {
		const p = readPayload(e);
		const originalId = p?.part ? undefined : p?.o?.id;
		if (typeof originalId !== "string") continue;
		const list = carriers.get(originalId);
		if (list) list.push(e);
		else carriers.set(originalId, [e]);
	}
	for (const e of alive) {
		const p = readPayload(e);
		if (!p?.part || !p.of) continue;
		const candidates = carriers.get(p.of) ?? [];
		const owner =
			candidates.find((c) => c.id !== e.id && c.groupIds.some((g) => e.groupIds.includes(g))) ??
			byId.get(p.of) ??
			candidates[0];
		if (!owner || owner.id === e.id) continue;
		slot(owner.id).parts.push(e);
		partOwner.set(e.id, owner.id);
		consumed.add(e.id);
	}
	for (const e of alive) {
		if (e.type !== "text" || !e.containerId || consumed.has(e.id)) continue;
		const container = byId.get(e.containerId);
		if (!container) continue;
		const ok = container.type === "arrow" || container.type === "line" || NATIVE_CONTAINERS.includes(container.type);
		if (ok || partOwner.has(container.id)) {
			if (ok && !partOwner.has(container.id)) slot(container.id).label = e;
			consumed.add(e.id);
		}
	}
	return { alive, byId, related, partOwner, consumed };
}

function relatedElements(e: ExcalidrawElement, idx: Indexes): ExcalidrawElement[] {
	return idx.alive.filter((other) => idx.partOwner.get(other.id) === e.id || other.containerId === e.id);
}

interface Ctx {
	idx: Indexes;
	files: Record<string, ExcalidrawBinaryFile>;
	scene: Scene;
}

function box(e: ExcalidrawElement) {
	return {
		x: num(e.x, 0),
		y: num(e.y, 0),
		w: Math.abs(num(e.width, 0)),
		h: Math.abs(num(e.height, 0)),
		angle: num(e.angle, 0),
	};
}

function commonFields(e: ExcalidrawElement, style: Style, syntheticGroup?: string) {
	return {
		id: e.id,
		...box(e),
		style,
		groupIds: (Array.isArray(e.groupIds) ? e.groupIds : []).filter(
			(g): g is string => typeof g === "string" && g !== syntheticGroup,
		),
		locked: e.locked === true,
		version: Math.max(1, num(e.version, 1)),
		...(typeof e.frameId === "string" ? { frameId: e.frameId } : {}),
		...(typeof e.link === "string" && e.link !== "" ? { link: e.link } : {}),
	};
}

function resolveBinding(raw: ExcalidrawBinding | null | undefined, ctx: Ctx): Binding | undefined {
	if (!raw || typeof raw.elementId !== "string") return undefined;
	let targetId = raw.elementId;
	let fx = num(raw.fixedPoint?.[0], 0.5);
	let fy = num(raw.fixedPoint?.[1], 0.5);
	const owner = ctx.idx.partOwner.get(targetId);
	if (owner) {
		// An arrow bound to a table row: express the fixed point relative to the whole table.
		const part = ctx.idx.byId.get(targetId);
		const main = ctx.idx.byId.get(owner);
		if (!part || !main || !(main.width > 0) || !(main.height > 0)) return undefined;
		fx = (part.x + fx * part.width - main.x) / main.width;
		fy = (part.y + fy * part.height - main.y) / main.height;
		targetId = owner;
	}
	const target = ctx.idx.byId.get(targetId);
	if (!target || ctx.idx.consumed.has(targetId) || (target.type === "text" && target.containerId)) return undefined;
	const floating = Math.abs(fx - 0.5) < 0.001 && Math.abs(fy - 0.5) < 0.001;
	const binding: Binding = { elementId: targetId, gap: num(raw.gap, 5) };
	if (!floating && raw.fixedPoint) binding.anchor = [fx, fy];
	return binding;
}

function labelOf(t: ExcalidrawElement | undefined): Label | undefined {
	return t && labelText(t) !== "" ? { text: labelText(t) } : undefined;
}

function convertShape(
	e: ExcalidrawElement,
	ctx: Ctx,
	kind: ShapeKind,
	styleSource: ExcalidrawElement,
	label: ExcalidrawElement | undefined,
	syntheticGroup?: string,
): ShapeElement {
	let style = convertStyle(styleSource);
	const b = box(e);
	if (kind === "rectangle" || kind === "diamond")
		style = { ...style, radius: cornerRadius(Math.min(b.w, b.h), e.roundness) };
	if (label) style = applyTextStyle(style, label);
	const data = preservedData(e);
	const lab = labelOf(label);
	return {
		...commonFields(e, style, syntheticGroup),
		type: "shape",
		shape: kind,
		...(lab ? { label: lab } : {}),
		...(data ? { data } : {}),
	};
}

function convertText(e: ExcalidrawElement): TextElement {
	const data = preservedData(e);
	return {
		...commonFields(e, applyTextStyle(convertStyle(e), e)),
		type: "text",
		text: labelText(e),
		autoSize: e.autoResize !== false,
		...(data ? { data } : {}),
	};
}

function convertLinear(e: ExcalidrawElement, ctx: Ctx, label: ExcalidrawElement | undefined): ConnectorElement {
	const raw = (
		e.points ?? [
			[0, 0],
			[num(e.width, 0), num(e.height, 0)],
		]
	).map((p): Vec2 => [num(p[0], 0), num(p[1], 0)]);
	const pts: Vec2[] =
		raw.length >= 2
			? raw
			: [
					[0, 0],
					[0, 0],
				];
	const [ox, oy] = pts[0]!;
	const points = pts.map((p): Vec2 => [p[0] - ox, p[1] - oy]);
	const xs = points.map((p) => p[0]);
	const ys = points.map((p) => p[1]);
	let style = convertStyle(e);
	if (label) style = applyTextStyle(style, label);
	const start = resolveBinding(e.startBinding, ctx);
	const end = resolveBinding(e.endBinding, ctx);
	const lab = labelOf(label);
	const data = preservedData(e);
	const { x: _x, y: _y, w: _w, h: _h, angle: _a, ...rest } = commonFields(e, style);
	return {
		...rest,
		x: num(e.x, 0) + ox,
		y: num(e.y, 0) + oy,
		w: Math.max(...xs) - Math.min(...xs),
		h: Math.max(...ys) - Math.min(...ys),
		angle: 0,
		type: "connector",
		points,
		routing: e.elbowed === true ? "elbow" : e.roundness ? "curved" : "straight",
		startHead: e.startArrowhead == null ? "none" : headFromExcalidraw(e.startArrowhead),
		// Excalidraw treats a missing endArrowhead on an arrow as "arrow" (data/restore.ts:672).
		endHead: e.endArrowhead === undefined && e.type === "arrow" ? "arrow" : headFromExcalidraw(e.endArrowhead ?? null),
		...(start ? { start } : {}),
		...(end ? { end } : {}),
		...(lab ? { label: lab } : {}),
		...(data ? { data } : {}),
	};
}

function convertFreedraw(e: ExcalidrawElement): FreedrawElement {
	const points = (e.points ?? []).map((p): Vec2 => [num(p[0], 0), num(p[1], 0)]);
	const data = preservedData(e);
	return {
		...commonFields(e, convertStyle(e)),
		type: "freedraw",
		points,
		pressures: e.simulatePressure === true ? [] : (e.pressures ?? []).filter((p) => typeof p === "number"),
		...(data ? { data } : {}),
	};
}

function convertImage(e: ExcalidrawElement, ctx: Ctx): ImageElement | null {
	const file = typeof e.fileId === "string" ? ctx.files[e.fileId] : undefined;
	if (!file || typeof file.dataURL !== "string") return null;
	const b = box(e);
	const asset = assetFromDataUrl(file.id ?? e.fileId!, file.dataURL, { width: b.w, height: b.h });
	if (!asset) return null;
	ctx.scene.assets[asset.id] = asset;
	const data = preservedData(e);
	const caption = ctx.idx.related.get(e.id)?.parts.find((p) => readPayload(p)?.part === "label");
	let label: Label | undefined;
	if (caption) {
		const raw = readPayload(caption)?.raw;
		const text = typeof raw === "string" ? raw : labelText(caption);
		label = {
			text,
			position: caption.y + caption.height / 2 < e.y ? "above" : caption.y > e.y + e.height ? "below" : "center",
		};
	}
	return {
		...commonFields(e, convertStyle(e)),
		type: "image",
		assetId: asset.id,
		...(label ? { label } : {}),
		...(data ? { data } : {}),
	};
}

function convertFrame(e: ExcalidrawElement): FrameElement {
	const data = preservedData(e);
	return {
		...commonFields(e, convertStyle(e)),
		type: "frame",
		name: typeof e.name === "string" ? e.name : "",
		...(data ? { data } : {}),
	};
}

/** Table restored after an edit in Excalidraw: geometry and style follow the main rectangle, columns come from the stored original. */
function convertTable(e: ExcalidrawElement, orig: TableElement, group: string | undefined): TableElement {
	const style = {
		...orig.style,
		...convertStyle(e),
		fontFamily: orig.style.fontFamily,
		fontSize: orig.style.fontSize,
		textColor: orig.style.textColor,
	};
	return { ...orig, ...commonFields(e, style, group) };
}

function convertPolygonShape(
	e: ExcalidrawElement,
	ctx: Ctx,
	orig: ShapeElement,
	rel: Related | undefined,
	group: string | undefined,
): ShapeElement {
	const outline = rel?.parts.find((p) => p.type === "line" && p.polygon === true) ?? e;
	const converted = convertShape(e, ctx, orig.shape, outline, rel?.label, group);
	return { ...orig, ...converted, style: { ...converted.style, radius: orig.style.radius } };
}

function convertOne(e: ExcalidrawElement, ctx: Ctx): Element | null {
	const rel = ctx.idx.related.get(e.id);
	const payload = readPayload(e);
	const orig = payload?.o ? normalizeElement(payload.o) : null;
	const group = payload?.g;

	if (orig && orig.id === e.id && payload?.s && payload.s === compositeSignature(e, relatedElements(e, ctx.idx))) {
		// The stored original references its asset by id; the bytes only exist in the file's `files` map.
		if (orig.type === "image") convertImage(e, ctx);
		return orig;
	}

	if (orig?.type === "table" && e.type === "rectangle") return convertTable(e, orig, group);
	if (orig?.type === "shape" && e.type === "rectangle" && group) return convertPolygonShape(e, ctx, orig, rel, group);

	let out: Element | null;
	switch (e.type) {
		case "rectangle":
		case "embeddable":
		case "iframe":
			out = convertShape(e, ctx, "rectangle", e, rel?.label);
			break;
		case "stickynote":
			out = convertShape(e, ctx, "note", e, rel?.label);
			break;
		case "ellipse":
			out = convertShape(e, ctx, "ellipse", e, rel?.label);
			break;
		case "diamond":
			out = convertShape(e, ctx, "diamond", e, rel?.label);
			break;
		case "text":
			out = convertText(e);
			break;
		case "line":
		case "arrow":
		case "draw":
			out = convertLinear(e, ctx, rel?.label);
			break;
		case "freedraw":
			out = convertFreedraw(e);
			break;
		case "image":
			out = convertImage(e, ctx);
			break;
		case "frame":
		case "magicframe":
			out = convertFrame(e);
			break;
		default:
			return null;
	}
	if (out && orig && orig.type === out.type) {
		// Edited in Excalidraw: keep identity-level extras of the original that Excalidraw cannot express.
		out = { ...out, data: { ...orig.data, ...out.data } as Record<string, unknown> };
		if (Object.keys(out.data ?? {}).length === 0) delete out.data;
	}
	return out;
}

/** A frame must precede its first child in Mewdraw (frames draw behind their contents); Excalidraw stores it after them. */
function frameFirst(elements: Element[]): Element[] {
	const out = [...elements];
	for (const frame of elements) {
		if (frame.type !== "frame") continue;
		const frameAt = out.indexOf(frame);
		const firstChild = out.findIndex((e) => e.frameId === frame.id);
		if (firstChild >= 0 && firstChild < frameAt) {
			out.splice(frameAt, 1);
			out.splice(firstChild, 0, frame);
		}
	}
	return out;
}

export function importExcalidrawData(data: ExcalidrawData): Scene {
	const scene = createScene();
	const idx = index(data.elements);
	const ctx: Ctx = { idx, files: data.files, scene };
	const converted: Element[] = [];
	for (const e of idx.alive) {
		if (idx.consumed.has(e.id)) continue;
		const el = convertOne(e, ctx);
		if (el) converted.push(el);
	}

	const ids = new Set(converted.map((e) => e.id));
	const frames = new Set(converted.filter((e) => e.type === "frame").map((e) => e.id));
	for (const el of converted) {
		if (el.frameId && !frames.has(el.frameId)) delete el.frameId;
		if (el.type === "connector") {
			if (el.start && !ids.has(el.start.elementId)) delete el.start;
			if (el.end && !ids.has(el.end.elementId)) delete el.end;
		}
	}
	scene.elements = frameFirst(converted);

	const bg = data.appState.viewBackgroundColor;
	if (typeof bg === "string") scene.settings.background = bg;
	const gridSize = data.appState.gridSize;
	if (data.appState.gridModeEnabled === true && typeof gridSize === "number") scene.settings.grid = gridSize;
	else if (data.appState.gridModeEnabled === undefined && typeof gridSize === "number" && gridSize > 0)
		scene.settings.grid = gridSize;
	return scene;
}
