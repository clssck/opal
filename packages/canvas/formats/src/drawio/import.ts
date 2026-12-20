/**
 * draw.io (`.drawio`, bare mxGraphModel, compressed or not) -> Mewdraw scene.
 *
 * Cells written by `toDrawio` carry a `mewdraw` attribute (original element + signature); if the signature
 * still matches, the original is restored verbatim. Everything else is converted from the style string.
 * Style keys, shape names, arrowheads and `<object>` attributes Mewdraw does not model are kept in
 * `data.drawio` and written back by `toDrawio`.
 */
import {
	type Binding,
	type ConnectorElement,
	type Element,
	type FrameElement,
	type ImageElement,
	type Scene,
	type ShapeElement,
	type ShapeKind,
	type Style,
	type InlineAsset,
	type TableColumn,
	type TableElement,
	type TextElement,
	type Vec2,
	DEFAULT_STYLE,
	createScene,
} from "@opal/canvas-model";
import { type Pt, type Rect, orthogonalRoute, orthogonalize, perimeterPoint } from "../common/geometry";
import { isObject, normalizeElement } from "../common/scene";
import { utf8Encode } from "../util/bytes";
import { assetFromBytes, assetFromDataUrl } from "../util/image";
import { childrenNamed, decodeEntities, firstChild, parseXml, type XmlNode } from "../util/xml";
import {
	type Cell,
	type CellIndex,
	compositeCellSignature,
	decompressDiagram,
	indexCells,
	parentOrigin,
	parseCells,
	vertexBox,
} from "./cells";
import { HEAD_STYLE, TABLE_HEADER_H, fontClass, headFromMarker, tokenKind } from "./export";
import { flag, numberProp, parseStyle } from "./style";

export interface FromDrawioOptions {
	/** Zero-based page (diagram) to import from a multi-page file. Default 0. */
	page?: number;
}

// ---------------------------------------------------------------------------------------------
// Locating the model
// ---------------------------------------------------------------------------------------------

/** The mxGraphModel element of an mxfile, diagram, bare model or draw.io SVG (`content` attribute). */
export function findModel(root: XmlNode, page = 0): XmlNode {
	if (root.name === "mxGraphModel") return root;
	if (root.name === "svg") {
		const content = root.attrs.content;
		if (!content) throw new Error("SVG has no embedded draw.io diagram");
		return findModel(parseXml(content.startsWith("<") ? content : decodeURIComponent(content)), page);
	}
	let diagram: XmlNode | undefined;
	if (root.name === "diagram") diagram = root;
	else if (root.name === "mxfile") {
		const pages = childrenNamed(root, "diagram");
		diagram = pages[Math.min(Math.max(0, page), pages.length - 1)];
	}
	if (!diagram) throw new Error("Not a draw.io file");
	const inline = firstChild(diagram, "mxGraphModel");
	if (inline) return inline;
	const text = diagram.text.trim();
	if (text === "") throw new Error("draw.io diagram is empty");
	return findModel(parseXml(text.startsWith("<") ? text : decompressDiagram(text)));
}

/** Number of pages in a draw.io file. */
export function drawioPageCount(xml: string): number {
	const root = parseXml(xml);
	return root.name === "mxfile" ? Math.max(1, childrenNamed(root, "diagram").length) : 1;
}

// ---------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------

/** Plain text of an HTML label: <br> and block ends become newlines, other tags are dropped, entities decoded. */
export function htmlToText(html: string): string {
	const s = html
		.replace(/<\/(div|p|li|h[1-6])>\s*$/i, "")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(div|p|li|h[1-6]|tr)>/gi, "\n")
		.replace(/<[^>]*>/g, "")
		.replace(/&nbsp;/g, " ");
	return decodeEntities(s);
}

function labelOf(cell: Cell, props: ReadonlyMap<string, string>): string {
	return flag(props, "html") || /<(br|div|p|span|b|i|u|font)[\s/>]/i.test(cell.value)
		? htmlToText(cell.value)
		: cell.value;
}

// ---------------------------------------------------------------------------------------------
// Style conversion
// ---------------------------------------------------------------------------------------------

const OWNED: Record<string, true> = Object.fromEntries(
	[
		"fillColor",
		"strokeColor",
		"strokeWidth",
		"dashed",
		"dashPattern",
		"opacity",
		"fontColor",
		"fontSize",
		"fontFamily",
		"fontSource",
		"align",
		"verticalAlign",
		"rotation",
		"locked",
		"arcSize",
		"absoluteArcSize",
		"sketch",
		"jiggle",
		"curveFitting",
		"whiteSpace",
		"html",
		"image",
		"imageAspect",
		"autosize",
		"resizable",
		"curved",
		"endArrow",
		"startArrow",
		"endFill",
		"startFill",
		"exitX",
		"exitY",
		"exitDx",
		"exitDy",
		"entryX",
		"entryY",
		"entryDx",
		"entryDy",
		"sourcePerimeterSpacing",
		"targetPerimeterSpacing",
		"labelBackgroundColor",
		"verticalLabelPosition",
		"orthogonalLoop",
		"jettySize",
		"container",
		"collapsible",
		"recursiveResize",
		"startSize",
		"childLayout",
		"fixedRows",
		"rowLines",
		"resizeLast",
		"fontStyle",
		"shape",
		"direction",
		"perimeter",
	].map((k) => [k, true] as const),
);

/** Named styles Mewdraw interprets; anything else is kept in `data.drawio.names`. */
const KNOWN_NAMES = ["ellipse", "rhombus", "triangle", "text", "group", "swimlane", "image", "label"];

/** Shape names the exporter regenerates itself, so they need no `data.drawio.shape`. */
const CANONICAL_SHAPES = [
	"ellipse",
	"rhombus",
	"triangle",
	"parallelogram",
	"hexagon",
	"cylinder3",
	"document",
	"cloud",
	"note",
	"image",
	"table",
	"tableRow",
	"swimlane",
];

function color(raw: string | undefined, fallback: string): string {
	if (raw === undefined || raw === "default" || raw === "inherit" || raw === "") return fallback;
	if (raw === "none") return "transparent";
	const short = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(raw);
	return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : raw;
}

function pickAlign(v: string | undefined): Style["textAlign"] {
	return v === "left" || v === "right" ? v : "center";
}

function pickVAlign(v: string | undefined): Style["verticalAlign"] {
	return v === "top" || v === "bottom" ? v : "middle";
}

function baseStyle(props: ReadonlyMap<string, string>, role: "vertex" | "text" | "edge"): Style {
	const sketch = flag(props, "sketch") || flag(props, "comic");
	const fillRaw = props.get("fillColor");
	const fill = color(fillRaw, role === "vertex" ? "#ffffff" : "transparent");
	let fillStyle: Style["fillStyle"] = fill === "transparent" ? "none" : "solid";
	const fs = props.get("fillStyle");
	if (sketch && fillStyle === "solid" && role === "vertex") {
		if (fs === "hatch" || (fs === undefined || fs === "auto" ? fill.toLowerCase() !== "#ffffff" : false))
			fillStyle = "hachure";
		else if (fs === "cross-hatch") fillStyle = "cross-hatch";
		else if (fs === "zigzag-line" || fs === "zigzag") fillStyle = "zigzag";
	}
	const dashed = flag(props, "dashed");
	const pattern = (props.get("dashPattern") ?? "").trim().split(/\s+/)[0];
	const strokeStyle: Style["strokeStyle"] = !dashed
		? "solid"
		: pattern !== undefined && pattern !== "" && Number(pattern) <= 2
			? "dotted"
			: "dashed";
	const jiggle = numberProp(props, "jiggle") ?? 2;
	return {
		...DEFAULT_STYLE,
		stroke: role === "text" ? DEFAULT_STYLE.stroke : color(props.get("strokeColor"), "#000000"),
		fill: role === "edge" ? "transparent" : fill,
		fillStyle: role === "edge" ? "none" : fillStyle,
		strokeWidth: numberProp(props, "strokeWidth") ?? 1,
		strokeStyle,
		roughness: sketch ? (jiggle >= 3 ? 2 : 1) : 0,
		radius: 0,
		opacity: Math.min(1, Math.max(0, (numberProp(props, "opacity") ?? 100) / 100)),
		fontFamily: fontClass(props.get("fontFamily")),
		fontSize: numberProp(props, "fontSize") ?? 12,
		textColor: color(props.get("fontColor"), "#000000"),
		textAlign: pickAlign(props.get("align")),
		verticalAlign: pickVAlign(props.get("verticalAlign")),
	};
}

interface DrawioData {
	style?: Record<string, string>;
	names?: string[];
	shape?: string;
	startArrow?: string;
	startFill?: string;
	endArrow?: string;
	endFill?: string;
	attrs?: Record<string, string>;
}

function collectData(
	cell: Cell,
	names: readonly string[],
	props: ReadonlyMap<string, string>,
	extra: Partial<DrawioData> = {},
): Record<string, unknown> | undefined {
	const d: DrawioData = { ...extra };
	const style: Record<string, string> = {};
	for (const [k, v] of props) {
		if (OWNED[k]) continue;
		if (cell.kind === "edge" && k === "rounded" && v === "0") continue;
		style[k] = v;
	}
	if (Object.keys(style).length > 0) d.style = style;
	const unknownNames = names.filter((n) => !KNOWN_NAMES.includes(n));
	if (unknownNames.length > 0) d.names = unknownNames;
	const attrs: Record<string, string> = {};
	for (const [k, v] of Object.entries(cell.attrs))
		if (k !== "mewdraw" && k !== "link" && k !== "placeholders") attrs[k] = v;
	if (Object.keys(attrs).length > 0) d.attrs = attrs;
	return Object.keys(d).length > 0 ? { drawio: d } : undefined;
}

function mergeData(
	orig: Element | null,
	converted: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
	const data = { ...orig?.data, ...converted };
	return Object.keys(data).length > 0 ? data : undefined;
}

// ---------------------------------------------------------------------------------------------
// Conversion context
// ---------------------------------------------------------------------------------------------

interface Ctx {
	cells: Cell[];
	byId: CellIndex;
	scene: Scene;
	/** cell id -> element id, for every cell that becomes (or is replaced by) a scene element. */
	ids: Map<string, string>;
	/** table row / row cell id -> owning table id and row index. */
	rowOf: Map<string, { table: string; row: number }>;
	elements: Map<string, Element>;
	frameCells: Set<string>;
	groupCells: Set<string>;
	consumed: Set<string>;
	assetByData: Map<string, string>;
	children: Map<string, Cell[]>;
}

function hiddenCell(cell: Cell, byId: CellIndex): boolean {
	let c: Cell | undefined = cell;
	for (let i = 0; c && i < 64; i++) {
		if (!c.visible) return true;
		c = byId.get(c.parent);
	}
	return false;
}

function groupIdOf(cell: Cell): string {
	return cell.id.startsWith("grp-") ? cell.id.slice(4) : cell.id;
}

function ancestry(cell: Cell, ctx: Ctx): { groupIds: string[]; frameId?: string } {
	const groupIds: string[] = [];
	let frameId: string | undefined;
	let p = ctx.byId.get(cell.parent);
	for (let i = 0; p && i < 64; i++) {
		if (ctx.groupCells.has(p.id)) groupIds.push(groupIdOf(p));
		else if (ctx.frameCells.has(p.id) && frameId === undefined) frameId = ctx.ids.get(p.id) ?? p.id;
		p = ctx.byId.get(p.parent);
	}
	return { groupIds, ...(frameId ? { frameId } : {}) };
}

function commonFields(cell: Cell, ctx: Ctx, id: string, box: Rect, angle: number, style: Style) {
	const a = ancestry(cell, ctx);
	return {
		id,
		x: box.x,
		y: box.y,
		w: box.w,
		h: box.h,
		angle,
		style,
		groupIds: a.groupIds,
		...(a.frameId ? { frameId: a.frameId } : {}),
		locked: false,
		version: 1,
		...(cell.attrs.link ? { link: cell.attrs.link } : {}),
	};
}

function rotationOf(props: ReadonlyMap<string, string>): number {
	return ((numberProp(props, "rotation") ?? 0) * Math.PI) / 180;
}

function radiusOf(props: ReadonlyMap<string, string>, box: Rect): number {
	if (!flag(props, "rounded")) return 0;
	const arc = numberProp(props, "arcSize");
	if (flag(props, "absoluteArcSize")) return Math.min(box.w / 2, box.h / 2, (arc ?? 20) / 2);
	return Math.min(box.w, box.h) * ((arc ?? 15) / 100);
}

// ---------------------------------------------------------------------------------------------
// Vertices
// ---------------------------------------------------------------------------------------------

function shapeKindOf(names: readonly string[], props: ReadonlyMap<string, string>): { kind: ShapeKind; raw?: string } {
	const token = props.get("shape") ?? names.find((n) => tokenKind(n) !== undefined);
	if (token) {
		const kind = tokenKind(token);
		if (kind) return { kind, ...(props.has("shape") && !CANONICAL_SHAPES.includes(token) ? { raw: token } : {}) };
		if (token === "cloud") return { kind: "cloud" };
		return { kind: "rectangle", ...(CANONICAL_SHAPES.includes(token) ? {} : { raw: token }) };
	}
	return { kind: "rectangle" };
}

function labelPosition(props: ReadonlyMap<string, string>): "below" | "above" | undefined {
	const v = props.get("verticalLabelPosition");
	return v === "bottom" ? "below" : v === "top" ? "above" : undefined;
}

/** Map every row and row cell of a table to its table element and row index, so edges bound to them resolve. */
function registerRows(cell: Cell, ctx: Ctx, id: string): void {
	const rows = (ctx.children.get(cell.id) ?? []).filter((c) => c.kind === "vertex");
	rows.forEach((row, i) => {
		ctx.rowOf.set(row.id, { table: id, row: i });
		for (const c of ctx.children.get(row.id) ?? []) ctx.rowOf.set(c.id, { table: id, row: i });
	});
}

function convertTable(cell: Cell, ctx: Ctx, id: string, orig: TableElement | null): TableElement {
	const { props } = parseStyle(cell.style);
	const box = vertexBox(cell, ctx.byId);
	registerRows(cell, ctx, id);
	const rows = (ctx.children.get(cell.id) ?? []).filter((c) => c.kind === "vertex");
	const columns: TableColumn[] = [];
	rows.forEach((row) => {
		const cols = (ctx.children.get(row.id) ?? [])
			.filter((c) => c.kind === "vertex")
			.sort((a, b) => (a.geometry?.x ?? 0) - (b.geometry?.x ?? 0));
		const texts = cols.map((c) => htmlToText(c.value));
		const isKey = (t: string | undefined) => t !== undefined && /^(PK|FK)(\s*,?\s*(PK|FK))?$/i.test(t.trim());
		let key: string | undefined;
		let name = "";
		let dataType: string | undefined;
		if (texts.length >= 3) [key, name, dataType] = texts as [string, string, string];
		else if (texts.length === 2) {
			if (isKey(texts[0])) [key, name] = texts as [string, string];
			else [name, dataType] = texts as [string, string];
		} else name = texts[0] ?? htmlToText(row.value);
		const col: TableColumn = { name };
		if (dataType) col.dataType = dataType;
		const k = key?.toUpperCase() ?? "";
		if (k.includes("PK") && k.includes("FK")) col.key = "pk-fk";
		else if (k.includes("PK")) col.key = "pk";
		else if (k.includes("FK")) col.key = "fk";
		columns.push(col);
	});
	const style = { ...baseStyle(props, "vertex"), fillStyle: "solid" as const };
	const title = labelOf(cell, props);
	const dot = title.indexOf(".");
	const named = orig
		? { name: orig.name, ...(orig.schema ? { schema: orig.schema } : {}) }
		: dot > 0
			? { name: title.slice(dot + 1), schema: title.slice(0, dot) }
			: { name: title };
	const data = mergeData(orig, collectData(cell, parseStyle(cell.style).names, props));
	return {
		...commonFields(cell, ctx, id, box, 0, style),
		type: "table",
		...named,
		columns:
			orig && orig.columns.length === columns.length ? orig.columns.map((c, i) => ({ ...c, ...columns[i]! })) : columns,
		...(data ? { data } : {}),
	};
}

/** `forcedId` pins the asset id (exact restore of a stored original, which already references its asset by id). */
function convertImageCell(
	cell: Cell,
	ctx: Ctx,
	id: string,
	props: Map<string, string>,
	names: string[],
	box: Rect,
	forcedId?: string,
): ImageElement | null {
	const url = props.get("image");
	if (!url || !url.startsWith("data:image/")) return null;
	const payload = url.slice(url.indexOf(",") + 1);
	const mime = /^data:([^;,]+)/.exec(url)?.[1] ?? "image/png";
	const size = { width: box.w, height: box.h };
	let asset: InlineAsset | null;
	if (/^(%3C|<)/i.test(payload)) {
		let svg = payload;
		try {
			svg = decodeURIComponent(payload);
		} catch {
			// raw markup that contains a literal "%"
		}
		asset = assetFromBytes(forcedId ?? `img-${id}`, mime, utf8Encode(svg), size);
	} else asset = assetFromDataUrl(forcedId ?? `img-${id}`, url, size, true);
	if (!asset) return null;
	const existing = forcedId ? undefined : ctx.assetByData.get(asset.data);
	if (existing) asset.id = existing;
	else {
		if (!ctx.assetByData.has(asset.data)) ctx.assetByData.set(asset.data, asset.id);
		ctx.scene.assets[asset.id] = asset;
	}
	const style = baseStyle(props, "text");
	const text = labelOf(cell, props);
	const position = labelPosition(props) ?? "below";
	const data = collectData(cell, names, props);
	return {
		...commonFields(cell, ctx, id, box, rotationOf(props), style),
		type: "image",
		assetId: asset.id,
		...(text !== "" ? { label: { text, position } } : {}),
		...(data ? { data } : {}),
	};
}

function convertVertex(cell: Cell, ctx: Ctx, id: string, orig: Element | null): Element | null {
	const { names, props } = parseStyle(cell.style);
	const box = vertexBox(cell, ctx.byId);
	const shapeToken = props.get("shape");

	if (shapeToken === "table") return convertTable(cell, ctx, id, orig?.type === "table" ? orig : null);

	if (ctx.frameCells.has(cell.id)) {
		const style = baseStyle(props, "vertex");
		style.radius = radiusOf(props, box);
		const data = mergeData(orig, collectData(cell, names, props));
		const frame: FrameElement = {
			...commonFields(cell, ctx, id, box, 0, style),
			type: "frame",
			name: labelOf(cell, props),
			...(data ? { data } : {}),
		};
		return frame;
	}

	if (shapeToken === "image" || names.includes("image")) {
		const img = convertImageCell(cell, ctx, id, props, names, box);
		if (img) return orig?.type === "image" ? { ...img, data: mergeData(orig, img.data) } : img;
	}

	if (names.includes("text") || shapeToken === "text") {
		const style = baseStyle(props, "text");
		const data = mergeData(orig, collectData(cell, names, props));
		const text: TextElement = {
			...commonFields(cell, ctx, id, box, rotationOf(props), style),
			type: "text",
			text: labelOf(cell, props),
			autoSize: flag(props, "autosize") || props.get("whiteSpace") !== "wrap",
			...(data ? { data } : {}),
		};
		return text;
	}

	const { kind, raw } = shapeKindOf(names, props);
	let angle = rotationOf(props);
	let geometry = box;
	if (kind === "triangle") {
		// draw.io triangles point east by default; Mewdraw's point up. Rotate the box a quarter turn per direction step.
		const turns = { north: 0, east: 1, south: 2, west: 3 }[props.get("direction") ?? "east"] ?? 1;
		if (turns % 2 === 1) {
			const cx = box.x + box.w / 2;
			const cy = box.y + box.h / 2;
			geometry = { x: cx - box.h / 2, y: cy - box.w / 2, w: box.h, h: box.w };
		}
		angle += (turns * Math.PI) / 2;
	}
	const style = baseStyle(props, "vertex");
	if (kind === "rectangle") style.radius = radiusOf(props, box);
	const text = labelOf(cell, props);
	const position = labelPosition(props);
	if (position) style.verticalAlign = "middle";
	const data = mergeData(orig, collectData(cell, names, props, raw ? { shape: raw } : {}));
	const shape: ShapeElement = {
		...commonFields(cell, ctx, id, geometry, angle, style),
		type: "shape",
		shape: kind,
		...(text !== "" ? { label: position ? { text, position } : { text } } : {}),
		...(data ? { data } : {}),
	};
	if (flag(props, "locked")) shape.locked = true;
	return shape;
}

// ---------------------------------------------------------------------------------------------
// Edges
// ---------------------------------------------------------------------------------------------

interface Terminal {
	elementId?: string;
	box?: Rect;
	outline: "rect" | "ellipse" | "diamond";
	row?: { table: string; row: number };
}

function terminalOf(cellId: string | undefined, ctx: Ctx): Terminal | undefined {
	if (!cellId) return undefined;
	const cell = ctx.byId.get(cellId);
	if (!cell || cell.kind !== "vertex") return undefined;
	const row = ctx.rowOf.get(cellId);
	const elementId = row ? row.table : ctx.ids.get(cellId);
	if (!elementId || !ctx.elements.has(elementId)) return undefined;
	const target = ctx.elements.get(elementId)!;
	const outline =
		target.type === "shape"
			? target.shape === "ellipse" || target.shape === "cloud"
				? "ellipse"
				: target.shape === "diamond"
					? "diamond"
					: "rect"
			: "rect";
	return { elementId, box: vertexBox(cell, ctx.byId), outline, ...(row ? { row } : {}) };
}

function headOf(
	props: ReadonlyMap<string, string>,
	side: "start" | "end",
): { head: ConnectorElement["startHead"]; raw: Partial<DrawioData> } {
	const marker = props.get(`${side}Arrow`) ?? (side === "end" ? "classic" : "none");
	const fillRaw = props.get(`${side}Fill`);
	const head = headFromMarker(marker, fillRaw !== "0");
	const [canon, canonFill] = HEAD_STYLE[head];
	const raw: Partial<DrawioData> = {};
	if (marker !== canon || (marker !== "none" && (fillRaw === "0" ? 0 : 1) !== canonFill)) {
		raw[`${side}Arrow`] = marker;
		if (fillRaw !== undefined) raw[`${side}Fill`] = fillRaw;
	}
	return { head, raw };
}

function anchorOf(props: ReadonlyMap<string, string>, side: "exit" | "entry"): Vec2 | undefined {
	const ax = numberProp(props, `${side}X`);
	const ay = numberProp(props, `${side}Y`);
	return ax !== undefined && ay !== undefined ? [ax, ay] : undefined;
}

function convertEdge(cell: Cell, ctx: Ctx, id: string, orig: Element | null): ConnectorElement | null {
	const { names, props } = parseStyle(cell.style);
	const [ox, oy] = parentOrigin(cell, ctx.byId);
	const g = cell.geometry ?? {};
	const wps = (g.points ?? []).map((p): Pt => [p[0] + ox, p[1] + oy]);
	const src = terminalOf(cell.source, ctx);
	const dst = terminalOf(cell.target, ctx);
	const style = baseStyle(props, "edge");
	const routing: ConnectorElement["routing"] =
		props.has("edgeStyle") && props.get("edgeStyle") !== "none"
			? "elbow"
			: flag(props, "curved")
				? "curved"
				: "straight";
	const horizontalFirst = (anchor: Vec2 | undefined, fallback: boolean) =>
		anchor ? anchor[0] === 0 || anchor[0] === 1 : fallback;

	const srcAnchor = anchorOf(props, "exit");
	const dstAnchor = anchorOf(props, "entry");
	// A fixed attachment point sits `gap` (perimeterSpacing) outside the outline, along the side's normal.
	const fixed = (t: Terminal | undefined, a: Vec2 | undefined, dx: number, dy: number, gap: number): Pt | undefined => {
		if (!t?.box || !a) return undefined;
		let x = t.box.x + a[0] * t.box.w + dx;
		let y = t.box.y + a[1] * t.box.h + dy;
		const fromCentreX = (a[0] - 0.5) * t.box.w;
		const fromCentreY = (a[1] - 0.5) * t.box.h;
		if (Math.abs(fromCentreX) >= Math.abs(fromCentreY)) x += Math.sign(fromCentreX) * gap;
		else y += Math.sign(fromCentreY) * gap;
		return [x, y];
	};
	const sp: Pt | undefined = g.sourcePoint ? [g.sourcePoint[0] + ox, g.sourcePoint[1] + oy] : undefined;
	const tp: Pt | undefined = g.targetPoint ? [g.targetPoint[0] + ox, g.targetPoint[1] + oy] : undefined;

	let a: Pt | undefined = fixed(
		src,
		srcAnchor,
		numberProp(props, "exitDx") ?? 0,
		numberProp(props, "exitDy") ?? 0,
		numberProp(props, "sourcePerimeterSpacing") ?? 0,
	);
	let b: Pt | undefined = fixed(
		dst,
		dstAnchor,
		numberProp(props, "entryDx") ?? 0,
		numberProp(props, "entryDy") ?? 0,
		numberProp(props, "targetPerimeterSpacing") ?? 0,
	);
	const centerOf = (t: Terminal | undefined): Pt | undefined =>
		t?.box ? [t.box.x + t.box.w / 2, t.box.y + t.box.h / 2] : undefined;
	if (!a && !src) a = sp ?? wps[0] ?? [0, 0];
	if (!b && !dst) b = tp ?? wps[wps.length - 1] ?? [a?.[0] ?? 0, a?.[1] ?? 0];
	if (!a && src?.box)
		a = perimeterPoint(
			src.outline,
			src.box,
			wps[0] ?? b ?? centerOf(dst) ?? sp ?? [src.box.x + src.box.w + 1, src.box.y + src.box.h / 2],
		);
	if (!b && dst?.box)
		b = perimeterPoint(
			dst.outline,
			dst.box,
			wps[wps.length - 1] ?? a ?? centerOf(src) ?? tp ?? [dst.box.x - 1, dst.box.y + dst.box.h / 2],
		);
	if (!a || !b) return null;

	let pts: Pt[];
	if (routing === "elbow") {
		pts =
			wps.length > 0
				? orthogonalize([a, ...wps, b])
				: orthogonalRoute(a, b, horizontalFirst(srcAnchor, Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])));
	} else pts = [a, ...wps, b];

	const bind = (t: Terminal | undefined, anchor: Vec2 | undefined, gapKey: string, other: Pt): Binding | undefined => {
		if (!t?.elementId) return undefined;
		const target = ctx.elements.get(t.elementId);
		const binding: Binding = { elementId: t.elementId, gap: numberProp(props, gapKey) ?? 0 };
		if (t.row && target?.type === "table" && target.h > 0) {
			const rowH = Math.max(1, target.h - TABLE_HEADER_H) / Math.max(1, target.columns.length);
			const ay = (TABLE_HEADER_H + (t.row.row + 0.5) * rowH) / target.h;
			const ax = anchor ? anchor[0] : other[0] < target.x + target.w / 2 ? 0 : 1;
			binding.anchor = [ax, ay];
		} else if (anchor) binding.anchor = anchor;
		return binding;
	};
	const start = bind(src, srcAnchor, "sourcePerimeterSpacing", pts[1] ?? b);
	const end = bind(dst, dstAnchor, "targetPerimeterSpacing", pts[pts.length - 2] ?? a);

	const sh = headOf(props, "start");
	const eh = headOf(props, "end");
	const xs = pts.map((p) => p[0] - a![0]);
	const ys = pts.map((p) => p[1] - a![1]);
	// Edge labels may be separate child cells of the edge (draw.io "edge label" vertices).
	let text = labelOf(cell, props);
	if (text === "") {
		const child = (ctx.children.get(cell.id) ?? []).find((c) => c.kind === "vertex" && c.value !== "");
		if (child) text = labelOf(child, parseStyle(child.style).props);
	}
	const data = mergeData(orig, collectData(cell, names, props, { ...sh.raw, ...eh.raw }));
	const connector: ConnectorElement = {
		...commonFields(
			cell,
			ctx,
			id,
			{ x: a[0], y: a[1], w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) },
			0,
			style,
		),
		type: "connector",
		points: pts.map((p): Vec2 => [p[0] - a![0], p[1] - a![1]]),
		routing,
		startHead: sh.head,
		endHead: eh.head,
		...(start ? { start } : {}),
		...(end ? { end } : {}),
		...(text !== "" ? { label: { text } } : {}),
		...(data ? { data } : {}),
	};
	if (flag(props, "locked")) connector.locked = true;
	return connector;
}

// ---------------------------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------------------------

function parsePayload(cell: Cell): { o: Element; s: string } | null {
	const raw = cell.attrs.mewdraw;
	if (!raw) return null;
	try {
		const p: unknown = JSON.parse(raw);
		if (!isObject(p) || p.v !== 1 || typeof p.s !== "string") return null;
		const o = normalizeElement(p.o);
		return o ? { o, s: p.s } : null;
	} catch {
		return null;
	}
}

export function importDrawioModel(model: XmlNode): Scene {
	const cells = parseCells(model);
	const byId = indexCells(cells);
	const scene = createScene();
	const ctx: Ctx = {
		cells,
		byId,
		scene,
		ids: new Map(),
		rowOf: new Map(),
		elements: new Map(),
		frameCells: new Set(),
		groupCells: new Set(),
		consumed: new Set(),
		assetByData: new Map(),
		children: new Map(),
	};
	for (const c of cells) {
		const list = ctx.children.get(c.parent) ?? [];
		list.push(c);
		ctx.children.set(c.parent, list);
	}

	// Classify containers before converting anything: groups, frames and tables swallow their children.
	for (const c of cells) {
		if (c.kind !== "vertex") continue;
		const { names, props } = parseStyle(c.style);
		const kids = ctx.children.get(c.id) ?? [];
		if (names.includes("group")) ctx.groupCells.add(c.id);
		else if (props.get("shape") === "table") {
			for (const d of descendantIds(c, ctx)) ctx.consumed.add(d);
		} else if (
			kids.some((k) => k.kind !== "layer" && !(k.kind === "vertex" && ctx.byId.get(k.parent)?.kind === "edge")) &&
			(names.includes("swimlane") || props.get("shape") === "swimlane" || flag(props, "container"))
		) {
			ctx.frameCells.add(c.id);
		}
	}
	for (const c of cells) {
		if (c.kind === "vertex" && ctx.byId.get(c.parent)?.kind === "edge") ctx.consumed.add(c.id);
	}

	// Decide tier per cell and fix element ids up front so edges can reference any element.
	const tier1 = new Map<string, Element>();
	const origOf = new Map<string, Element>();
	for (const c of cells) {
		if (c.kind === "layer" || ctx.consumed.has(c.id) || ctx.groupCells.has(c.id) || hiddenCell(c, byId)) continue;
		const payload = parsePayload(c);
		if (payload) {
			origOf.set(c.id, payload.o);
			const composite =
				payload.o.type === "table" ? compositeCellSignature(c, cells, byId) : compositeCellSignature(c, [], byId);
			if (composite === payload.s) tier1.set(c.id, payload.o);
		}
		ctx.ids.set(c.id, origOf.get(c.id)?.id ?? c.id);
	}

	const order: { cell: Cell; element: Element }[] = [];
	const convertPass = (edges: boolean) => {
		for (const c of cells) {
			if (!ctx.ids.has(c.id) || (c.kind === "edge") !== edges) continue;
			const id = ctx.ids.get(c.id)!;
			const orig = origOf.get(c.id) ?? null;
			let el: Element | null = tier1.get(c.id) ?? null;
			if (el?.type === "table") registerRows(c, ctx, id);
			if (el?.type === "image") {
				const { names, props } = parseStyle(c.style);
				convertImageCell(c, ctx, id, props, names, vertexBox(c, ctx.byId), el.assetId);
			}
			if (!el) el = c.kind === "edge" ? convertEdge(c, ctx, id, orig) : convertVertex(c, ctx, id, orig);
			if (!el) continue;
			ctx.elements.set(id, el);
			order.push({ cell: c, element: el });
		}
	};
	convertPass(false);
	convertPass(true);

	// Restore document order (vertices and edges interleaved as in the file).
	const position = new Map(cells.map((c, i) => [c.id, i]));
	order.sort((p, q) => position.get(p.cell.id)! - position.get(q.cell.id)!);
	let elements = order.map((o) => o.element);
	const ids = new Set(elements.map((e) => e.id));
	elements = frameFirst(elements);
	for (const el of elements) {
		if (el.frameId && !ids.has(el.frameId)) delete el.frameId;
		if (el.type === "connector") {
			if (el.start && !ids.has(el.start.elementId)) delete el.start;
			if (el.end && !ids.has(el.end.elementId)) delete el.end;
		}
	}
	scene.elements = elements;

	const bg = model.attrs.background;
	if (bg && bg !== "none") scene.settings.background = color(bg, "#ffffff");
	if (model.attrs.grid === "1") scene.settings.grid = Number(model.attrs.gridSize) || 10;
	return scene;
}

function descendantIds(cell: Cell, ctx: Ctx): string[] {
	const out: string[] = [];
	const stack = [...(ctx.children.get(cell.id) ?? [])];
	while (stack.length > 0) {
		const c = stack.pop()!;
		out.push(c.id);
		stack.push(...(ctx.children.get(c.id) ?? []));
	}
	return out;
}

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

export function fromDrawio(xml: string, options: FromDrawioOptions = {}): Scene {
	return importDrawioModel(findModel(parseXml(xml), options.page ?? 0));
}
