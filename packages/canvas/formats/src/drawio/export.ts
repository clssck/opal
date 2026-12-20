/**
 * Mewdraw scene -> draw.io (`.drawio`, mxfile / mxGraphModel).
 *
 * Shapes map to vertices with draw.io's own shape names, connectors to edges with source/target, anchors
 * (exitX/entryX...) and waypoints, frames to container vertices, groups to `group` cells, tables to native
 * `shape=table` / `tableRow` cells. Every element is wrapped in an `<object>` carrying a `mewdraw` attribute
 * (the original element plus a signature) unless `exact: false`, so re-importing an untouched file is exact.
 */
import {
	type ArrowHead,
	type Element,
	type Scene,
	type Style,
	type TableElement,
	sceneBounds,
	unrotatedBox,
} from "@opal/canvas-model";
import { packElement } from "../common/scene";
import { utf8ToBase64 } from "../util/bytes";
import { inlineData } from "../util/image";
import { escapeText } from "../util/xml";
import { type Cell, compositeCellSignature, compressDiagram, indexCells, modelXml, newCell } from "./cells";
import { buildStyle } from "./style";

export interface ToDrawioOptions {
	/** Deflate + base64 the diagram body like draw.io does by default for files. Default false (readable XML). */
	compressed?: boolean;
	/** Embed the original Mewdraw element in each cell for lossless re-import. Default true. */
	exact?: boolean;
}

type Pt = [number, number];
type Props = Map<string, string>;

export const TABLE_HEADER_H = 34;
const KEY_CELL_W = 36;

/** [draw.io marker, fill flag] for each Mewdraw arrowhead. Markers: Format.js:139-172 and Shapes.js (mxMarker). */
export const HEAD_STYLE: Record<ArrowHead, readonly [string, 0 | 1]> = {
	none: ["none", 0],
	arrow: ["open", 0],
	triangle: ["block", 1],
	"triangle-outline": ["block", 0],
	dot: ["oval", 1],
	"circle-outline": ["oval", 0],
	bar: ["dash", 0],
	diamond: ["diamond", 1],
	"diamond-outline": ["diamond", 0],
	one: ["ERone", 0],
	many: ["ERmany", 0],
	"one-only": ["ERmandOne", 0],
	"zero-or-one": ["ERzeroToOne", 0],
	"one-or-many": ["ERoneToMany", 0],
	"zero-or-many": ["ERzeroToMany", 0],
};

/** Hand-drawn family draw.io uses in sketch mode (diagramly/Editor.js:24-25). */
export const HAND_FONT = "Architects Daughter";
export const HAND_FONT_SOURCE = "https%3A%2F%2Ffonts.googleapis.com%2Fcss%3Ffamily%3DArchitects%2BDaughter";

const FONT_NAMES = { hand: HAND_FONT, sans: "Helvetica", mono: "Courier New" } as const;

/** HTML label for `html=1` cells: escape, then turn newlines into <br>. */
export function htmlLabel(text: string): string {
	return escapeText(text).replace(/\n/g, "<br>");
}

function split(color: string): { hex: string; alpha: number } {
	const m = /^(#[0-9a-fA-F]{6})([0-9a-fA-F]{2})$/.exec(color);
	return m ? { hex: m[1]!, alpha: Number.parseInt(m[2]!, 16) / 255 } : { hex: color, alpha: 1 };
}

function paint(props: Props, key: "fillColor" | "strokeColor" | "fontColor", color: string, opacityKey?: string): void {
	if (color === "transparent" || color === "none") {
		props.set(key, "none");
		return;
	}
	const { hex, alpha } = split(color);
	props.set(key, hex);
	if (alpha < 1 && opacityKey) props.set(opacityKey, String(Math.round(alpha * 100)));
}

function commonProps(s: Style, props: Props, kind: "vertex" | "edge" | "text"): void {
	if (kind !== "text") {
		paint(props, "strokeColor", s.stroke, "strokeOpacity");
		props.set("strokeWidth", String(s.strokeWidth));
		if (s.strokeStyle !== "solid") {
			props.set("dashed", "1");
			props.set("dashPattern", s.strokeStyle === "dotted" ? "1 3" : "8 8");
		}
	}
	if (kind === "vertex") {
		paint(props, "fillColor", s.fillStyle === "none" ? "none" : s.fill, "fillOpacity");
		if (s.roughness > 0) {
			props.set("sketch", "1");
			props.set("curveFitting", "1");
			props.set("jiggle", s.roughness === 2 ? "4" : "2");
			if (s.fillStyle === "hachure") props.set("fillStyle", "hatch");
			else if (s.fillStyle === "cross-hatch") props.set("fillStyle", "cross-hatch");
			else if (s.fillStyle === "zigzag") props.set("fillStyle", "zigzag-line");
		}
	}
	if (s.opacity < 1) props.set("opacity", String(Math.round(s.opacity * 100)));
	paint(props, "fontColor", s.textColor, "textOpacity");
	props.set("fontSize", String(s.fontSize));
	props.set("fontFamily", FONT_NAMES[s.fontFamily]);
	if (s.fontFamily === "hand") props.set("fontSource", HAND_FONT_SOURCE);
	props.set("align", s.textAlign);
	props.set("verticalAlign", s.verticalAlign);
}

function shapeTokens(el: Extract<Element, { type: "shape" }>, props: Props): string[] {
	const { w, h } = unrotatedBox(el);
	switch (el.shape) {
		case "ellipse":
			return ["ellipse"];
		case "diamond":
			props.set("perimeter", "rhombusPerimeter");
			return ["rhombus"];
		case "triangle":
			props.set("perimeter", "trianglePerimeter");
			props.set("direction", "north");
			return ["triangle"];
		case "parallelogram":
			props.set("shape", "parallelogram");
			props.set("perimeter", "parallelogramPerimeter");
			props.set("fixedSize", "1");
			props.set("size", String(Math.round(w * 0.2 * 100) / 100));
			return [];
		case "hexagon":
			props.set("shape", "hexagon");
			props.set("perimeter", "hexagonPerimeter2");
			props.set("fixedSize", "1");
			props.set("size", String(Math.round(w * 0.25 * 100) / 100));
			return [];
		case "cylinder":
			props.set("shape", "cylinder3");
			props.set("boundedLbl", "1");
			props.set("backgroundOutline", "1");
			props.set("size", String(Math.max(5, Math.round(h * 0.12 * 100) / 100)));
			return [];
		case "document":
			props.set("shape", "document");
			props.set("boundedLbl", "1");
			return [];
		case "cloud":
			props.set("shape", "cloud");
			return ["ellipse"];
		case "note":
			props.set("shape", "note");
			props.set("backgroundOutline", "1");
			props.set("darkOpacity", "0.05");
			props.set("size", "14");
			return [];
		default:
			return [];
	}
}

/** `data.drawio` as stored by the importer: unmapped style keys, original shape token, arrowheads, custom `<object>` attributes. */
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

function drawioData(el: Element): DrawioData {
	const d = el.data?.drawio;
	return typeof d === "object" && d !== null ? (d as DrawioData) : {};
}

/** Keys that only make sense while the edge keeps an elbow route. */
const ROUTING_KEYS = ["edgeStyle", "elbow", "orthogonalLoop", "jettySize", "segment"];

function overlay(el: Element, props: Props, names: string[]): void {
	const d = drawioData(el);
	for (const [k, v] of Object.entries(d.style ?? {})) {
		if (el.type === "connector" && el.routing !== "elbow" && ROUTING_KEYS.includes(k)) continue;
		if (k === "fontFamily" && v !== FONT_NAMES[el.style.fontFamily] && fontClass(v) !== el.style.fontFamily) continue;
		props.set(k, v);
	}
	for (const n of d.names ?? []) if (!names.includes(n)) names.push(n);
}

const MONO = /courier|consolas|monaco|mono|lucida console|source code/i;
const HAND =
	/architects daughter|comic|caveat|kalam|patrick hand|indie flower|shadows into light|gloria|handlee|permanent marker/i;

export function fontClass(name: string | undefined): "hand" | "sans" | "mono" {
	if (!name) return "sans";
	if (HAND.test(name)) return "hand";
	if (MONO.test(name)) return "mono";
	return "sans";
}

interface GroupInfo {
	id: string;
	outer: string | undefined;
	frame: string | undefined;
	members: Element[];
}

interface Ctx {
	exact: boolean;
	scene: Scene;
	cells: Cell[];
	emitted: Set<string>;
	byId: Map<string, Element>;
	frames: Set<string>;
	groups: Map<string, GroupInfo>;
	groupBox: Map<string, { x: number; y: number; w: number; h: number }>;
	tableRows: Map<string, { rowH: number; count: number }>;
	pending: { cell: Cell; el: Element; composite: boolean; extra?: Record<string, unknown> }[];
}

export const groupCellId = (gid: string): string => `grp-${gid}`;
/** draw.io reserves ids "0" and "1" for the root and default layer. */
export const cellId = (id: string): string => (id === "0" || id === "1" ? `m-${id}` : id);

function parentCellOf(el: Element, ctx: Ctx): string {
	const g = el.groupIds[0];
	if (g && ctx.groups.has(g)) return groupCellId(g);
	if (el.type !== "frame" && el.frameId && ctx.frames.has(el.frameId)) return cellId(el.frameId);
	return "1";
}

function originOf(parent: string, ctx: Ctx): Pt {
	if (parent === "1") return [0, 0];
	if (parent.startsWith("grp-")) {
		const b = ctx.groupBox.get(parent.slice(4));
		return b ? [b.x, b.y] : [0, 0];
	}
	const el = ctx.byId.get(parent);
	if (el && !parent.startsWith("m-")) return [el.x, el.y];
	return [0, 0];
}

function ensureParent(el: Element, ctx: Ctx): void {
	const parent = parentCellOf(el, ctx);
	if (parent === "1") return;
	if (parent.startsWith("grp-")) ensureGroup(parent.slice(4), ctx);
	else {
		const frame = ctx.byId.get(parent);
		if (frame) emitElement(frame, ctx);
	}
}

function ensureGroup(gid: string, ctx: Ctx): void {
	const id = groupCellId(gid);
	if (ctx.emitted.has(id)) return;
	ctx.emitted.add(id);
	const info = ctx.groups.get(gid)!;
	const parent =
		info.outer && ctx.groups.has(info.outer)
			? groupCellId(info.outer)
			: info.frame && ctx.frames.has(info.frame)
				? cellId(info.frame)
				: "1";
	if (parent.startsWith("grp-")) ensureGroup(parent.slice(4), ctx);
	else if (parent !== "1") {
		const frame = ctx.byId.get(parent);
		if (frame) emitElement(frame, ctx);
	}
	const box = ctx.groupBox.get(gid)!;
	const [ox, oy] = originOf(parent, ctx);
	ctx.cells.push(
		newCell({
			id,
			kind: "vertex",
			parent,
			style: "group;",
			geometry: { x: box.x - ox, y: box.y - oy, width: box.w, height: box.h },
		}),
	);
}

function imageStyleValue(asset: Scene["assets"][string]): string {
	const data = inlineData(asset);
	// The `;base64` marker is dropped because `;` ends a style entry; draw.io re-adds it (mxGraph.js:3506).
	if (asset.mime === "image/svg+xml") return `data:image/svg+xml,${utf8ToBase64(data)}`;
	const m = /^data:([^;,]+)(?:;base64)?,(.*)$/s.exec(data);
	return m ? `data:${m[1]},${m[2]}` : data;
}

function labelProps(label: { position?: "center" | "below" | "above" } | undefined, props: Props): void {
	if (label?.position === "below") {
		props.set("verticalLabelPosition", "bottom");
		props.set("verticalAlign", "top");
	} else if (label?.position === "above") {
		props.set("verticalLabelPosition", "top");
		props.set("verticalAlign", "bottom");
	}
}

function vertexCell(el: Element, ctx: Ctx, names: string[], props: Props, value: string): Cell {
	const parent = parentCellOf(el, ctx);
	const [ox, oy] = originOf(parent, ctx);
	const box = unrotatedBox(el);
	if (el.angle !== 0) props.set("rotation", String(Math.round(((el.angle * 180) / Math.PI) * 1000) / 1000));
	if (el.locked) props.set("locked", "1");
	overlay(el, props, names);
	const cell = newCell({
		id: cellId(el.id),
		kind: "vertex",
		parent,
		value,
		style: buildStyle(names, props),
		geometry: { x: box.x - ox, y: box.y - oy, width: box.w, height: box.h },
	});
	decorate(cell, el, ctx);
	return cell;
}

function decorate(cell: Cell, el: Element, ctx: Ctx, composite = false, extra?: Record<string, unknown>): void {
	const custom = drawioData(el).attrs;
	if (custom) Object.assign(cell.attrs, custom);
	if (el.link) cell.attrs.link = el.link;
	ctx.pending.push({ cell, el, composite, ...(extra ? { extra } : {}) });
}

function emitShape(el: Extract<Element, { type: "shape" }>, ctx: Ctx): void {
	const props: Props = new Map();
	const names: string[] = [];
	props.set("whiteSpace", "wrap");
	props.set("html", "1");
	commonProps(el.style, props, "vertex");
	const tokens = shapeTokens(el, props);
	names.push(...tokens);
	const raw = drawioData(el).shape;
	if (raw && (el.shape === "rectangle" || tokenKind(raw) === el.shape)) {
		props.set("shape", raw);
		const i = names.indexOf(raw);
		if (i >= 0) names.splice(i, 1);
	}
	if (el.shape === "rectangle" && el.style.radius > 0) {
		props.set("rounded", "1");
		props.set("absoluteArcSize", "1");
		props.set("arcSize", String(Math.round(el.style.radius * 2 * 100) / 100));
	}
	labelProps(el.label, props);
	ctx.cells.push(vertexCell(el, ctx, names, props, el.label ? htmlLabel(el.label.text) : ""));
}

/** draw.io shape name -> Mewdraw kind for names that map onto a native kind. */
export function tokenKind(token: string): Extract<Element, { type: "shape" }>["shape"] | undefined {
	switch (token) {
		case "ellipse":
		case "doubleEllipse":
			return "ellipse";
		case "rhombus":
			return "diamond";
		case "triangle":
			return "triangle";
		case "parallelogram":
			return "parallelogram";
		case "hexagon":
			return "hexagon";
		case "cylinder":
		case "cylinder2":
		case "cylinder3":
		case "datastore":
			return "cylinder";
		case "document":
			return "document";
		case "cloud":
			return "cloud";
		case "note":
		case "note2":
			return "note";
		default:
			return undefined;
	}
}

function emitText(el: Extract<Element, { type: "text" }>, ctx: Ctx): void {
	const props: Props = new Map();
	props.set("html", "1");
	props.set("whiteSpace", "wrap");
	props.set("strokeColor", "none");
	props.set("fillColor", "none");
	commonProps(el.style, props, "text");
	if (el.autoSize) {
		props.set("autosize", "1");
		props.set("resizable", "0");
	}
	ctx.cells.push(vertexCell(el, ctx, ["text"], props, htmlLabel(el.text)));
}

function emitImage(el: Extract<Element, { type: "image" }>, ctx: Ctx): void {
	const asset = ctx.scene.assets[el.assetId];
	if (!asset) return;
	const props: Props = new Map();
	props.set("shape", "image");
	props.set("html", "1");
	props.set("imageAspect", "0");
	props.set("verticalLabelPosition", "bottom");
	props.set("verticalAlign", "top");
	commonProps(el.style, props, "text");
	props.set("image", imageStyleValue(asset));
	labelProps({ position: el.label?.position ?? "below" }, props);
	ctx.cells.push(vertexCell(el, ctx, [], props, el.label ? htmlLabel(el.label.text) : ""));
}

function emitFrame(el: Extract<Element, { type: "frame" }>, ctx: Ctx): void {
	const props: Props = new Map();
	props.set("whiteSpace", "wrap");
	props.set("html", "1");
	props.set("container", "1");
	props.set("collapsible", "0");
	props.set("recursiveResize", "0");
	commonProps(el.style, props, "vertex");
	props.set("align", "left");
	props.set("verticalAlign", "top");
	props.set("spacingLeft", "8");
	const cell = vertexCell(el, ctx, [], props, htmlLabel(el.name));
	ctx.cells.push(cell);
}

function emitTable(el: TableElement, ctx: Ctx): void {
	const props: Props = new Map();
	props.set("startSize", String(TABLE_HEADER_H));
	props.set("container", "1");
	props.set("collapsible", "0");
	props.set("childLayout", "tableLayout");
	props.set("fixedRows", "1");
	props.set("rowLines", "0");
	props.set("fontStyle", "1");
	props.set("resizeLast", "1");
	props.set("html", "1");
	commonProps(el.style, props, "vertex");
	props.set("shape", "table");
	props.set("align", "center");
	const title = el.schema ? `${el.schema}.${el.name}` : el.name;
	const table = vertexCell(el, ctx, [], props, htmlLabel(title));
	ctx.cells.push(table);

	const count = Math.max(1, el.columns.length);
	const rowH = Math.max(1, el.h - TABLE_HEADER_H) / count;
	ctx.tableRows.set(el.id, { rowH, count: el.columns.length });
	const typeW = Math.round(el.w * 0.35);
	const nameW = Math.max(1, el.w - KEY_CELL_W - typeW);
	el.columns.forEach((col, i) => {
		const rowId = `${el.id}:row${i}`;
		ctx.cells.push(
			newCell({
				id: rowId,
				kind: "vertex",
				parent: table.id,
				style:
					"shape=tableRow;horizontal=0;startSize=0;swimlaneHead=0;swimlaneBody=0;fillColor=none;collapsible=0;dropTarget=0;" +
					"points=[[0,0.5],[1,0.5]];portConstraint=eastwest;top=0;left=0;right=0;bottom=" +
					`${i === el.columns.length - 1 ? 0 : 1};`,
				geometry: { x: 0, y: TABLE_HEADER_H + i * rowH, width: el.w, height: rowH },
			}),
		);
		const cellStyle = (extra: string) =>
			`shape=partialRectangle;connectable=0;fillColor=none;top=0;left=0;bottom=0;right=0;overflow=hidden;whiteSpace=wrap;html=1;${extra}` +
			`fontSize=${el.style.fontSize};fontColor=${split(el.style.textColor).hex};`;
		const badge = col.key === "pk" ? "PK" : col.key === "fk" ? "FK" : col.key === "pk-fk" ? "PK, FK" : "";
		ctx.cells.push(
			newCell({
				id: `${rowId}:k`,
				kind: "vertex",
				parent: rowId,
				value: badge,
				style: cellStyle("fontStyle=1;"),
				geometry: { x: 0, y: 0, width: KEY_CELL_W, height: rowH },
			}),
			newCell({
				id: `${rowId}:n`,
				kind: "vertex",
				parent: rowId,
				value: htmlLabel(col.name),
				style: cellStyle("align=left;spacingLeft=6;"),
				geometry: { x: KEY_CELL_W, y: 0, width: nameW, height: rowH },
			}),
			newCell({
				id: `${rowId}:t`,
				kind: "vertex",
				parent: rowId,
				value: htmlLabel(col.dataType ?? ""),
				style: cellStyle("align=right;spacingRight=6;"),
				geometry: { x: KEY_CELL_W + nameW, y: 0, width: typeW, height: rowH },
			}),
		);
	});
	const last = ctx.pending[ctx.pending.length - 1];
	if (last) last.composite = true;
}

/** Terminal cell and anchor style for one end of a connector. */
function terminalOf(
	el: Extract<Element, { type: "connector" }>,
	side: "start" | "end",
	ctx: Ctx,
): { id?: string; props: [string, string][] } {
	const b = side === "start" ? el.start : el.end;
	if (!b) return { props: [] };
	const target = ctx.byId.get(b.elementId);
	if (!target) return { props: [] };
	const key = side === "start" ? "exit" : "entry";
	const out: [string, string][] = [];
	let id = cellId(b.elementId);
	if (b.anchor) {
		let [ax, ay] = b.anchor;
		const rows = ctx.tableRows.get(b.elementId);
		if (target.type === "table" && rows && rows.count > 0) {
			const ty = ay * target.h - TABLE_HEADER_H;
			if (ty >= 0) {
				const i = Math.min(rows.count - 1, Math.floor(ty / rows.rowH));
				id = `${b.elementId}:row${i}`;
				ay = 0.5;
			}
		}
		out.push(
			[`${key}X`, String(Math.round(ax * 10000) / 10000)],
			[`${key}Y`, String(Math.round(ay * 10000) / 10000)],
			[`${key}Dx`, "0"],
			[`${key}Dy`, "0"],
		);
	}
	if (b.gap > 0) out.push([side === "start" ? "sourcePerimeterSpacing" : "targetPerimeterSpacing", String(b.gap)]);
	return { id, props: out };
}

function headProps(el: Extract<Element, { type: "connector" }>, side: "start" | "end", props: Props): void {
	const head = side === "start" ? el.startHead : el.endHead;
	const d = drawioData(el);
	const rawArrow = side === "start" ? d.startArrow : d.endArrow;
	const rawFill = side === "start" ? d.startFill : d.endFill;
	let [marker, fill] = HEAD_STYLE[head];
	if (rawArrow && headFromMarker(rawArrow, rawFill === undefined ? true : rawFill !== "0") === head) {
		marker = rawArrow;
		fill = rawFill === "0" ? 0 : 1;
	}
	if (side === "start" && marker === "none") return;
	props.set(`${side}Arrow`, marker);
	if (marker !== "none") props.set(`${side}Fill`, String(fill));
}

/** draw.io arrow marker -> Mewdraw head (`fill` is the start/endFill flag, default true). */
export function headFromMarker(marker: string | undefined, fill: boolean): ArrowHead {
	switch (marker) {
		case undefined:
		case "none":
			return "none";
		case "classic":
		case "classicThin":
		case "block":
		case "blockThin":
		case "async":
			return fill ? "triangle" : "triangle-outline";
		case "open":
		case "openThin":
		case "openAsync":
			return "arrow";
		case "oval":
		case "circle":
			return fill ? "dot" : "circle-outline";
		case "diamond":
		case "diamondThin":
			return fill ? "diamond" : "diamond-outline";
		case "dash":
		case "baseDash":
			return "bar";
		case "ERone":
			return "one";
		case "ERmany":
			return "many";
		case "ERmandOne":
			return "one-only";
		case "ERzeroToOne":
			return "zero-or-one";
		case "ERoneToMany":
			return "one-or-many";
		case "ERzeroToMany":
			return "zero-or-many";
		default:
			return "arrow";
	}
}

function edgeCell(
	el: Extract<Element, { type: "connector" | "freedraw" }>,
	ctx: Ctx,
	props: Props,
	names: string[],
	value: string,
	abs: Pt[],
	source?: string,
	target?: string,
): Cell {
	const parent = parentCellOf(el, ctx);
	const [ox, oy] = originOf(parent, ctx);
	const rel = abs.map((p): Pt => [p[0] - ox, p[1] - oy]);
	if (el.locked) props.set("locked", "1");
	overlay(el, props, names);
	const geometry: NonNullable<Cell["geometry"]> = { relative: true };
	if (!source) geometry.sourcePoint = rel[0]!;
	if (!target) geometry.targetPoint = rel[rel.length - 1]!;
	if (rel.length > 2) geometry.points = rel.slice(1, -1);
	const cell = newCell({ id: cellId(el.id), kind: "edge", parent, value, style: buildStyle(names, props), geometry });
	if (source) cell.source = source;
	if (target) cell.target = target;
	decorate(cell, el, ctx);
	return cell;
}

function emitConnector(el: Extract<Element, { type: "connector" }>, ctx: Ctx): void {
	const props: Props = new Map();
	if (el.routing === "elbow") {
		props.set("edgeStyle", "orthogonalEdgeStyle");
		props.set("rounded", "0");
		props.set("orthogonalLoop", "1");
		props.set("jettySize", "auto");
	} else if (el.routing === "curved") {
		props.set("curved", "1");
	}
	props.set("html", "1");
	commonProps(el.style, props, "edge");
	props.set("labelBackgroundColor", "none");
	headProps(el, "start", props);
	headProps(el, "end", props);
	const start = terminalOf(el, "start", ctx);
	const end = terminalOf(el, "end", ctx);
	for (const [k, v] of [...start.props, ...end.props]) props.set(k, v);
	const abs = el.points.map((p): Pt => [el.x + p[0], el.y + p[1]]);
	ctx.cells.push(edgeCell(el, ctx, props, [], el.label ? htmlLabel(el.label.text) : "", abs, start.id, end.id));
}

function emitFreedraw(el: Extract<Element, { type: "freedraw" }>, ctx: Ctx): void {
	if (el.points.length < 2) return;
	const props: Props = new Map();
	props.set("html", "1");
	props.set("rounded", "0");
	commonProps(el.style, props, "edge");
	props.set("startArrow", "none");
	props.set("endArrow", "none");
	const abs = el.points.map((p): Pt => [el.x + p[0], el.y + p[1]]);
	ctx.cells.push(edgeCell(el, ctx, props, [], "", abs));
}

function emitElement(el: Element, ctx: Ctx): void {
	if (ctx.emitted.has(el.id)) return;
	ctx.emitted.add(el.id);
	ensureParent(el, ctx);
	switch (el.type) {
		case "shape":
			return emitShape(el, ctx);
		case "text":
			return emitText(el, ctx);
		case "image":
			return emitImage(el, ctx);
		case "frame":
			return emitFrame(el, ctx);
		case "table":
			return emitTable(el, ctx);
		case "connector":
			return emitConnector(el, ctx);
		case "freedraw":
			return emitFreedraw(el, ctx);
	}
}

function collectGroups(scene: Scene, ctx: Ctx): void {
	for (const el of scene.elements) {
		el.groupIds.forEach((gid, i) => {
			let info = ctx.groups.get(gid);
			if (!info) {
				info = { id: gid, outer: el.groupIds[i + 1], frame: el.type !== "frame" ? el.frameId : undefined, members: [] };
				ctx.groups.set(gid, info);
			}
			info.members.push(el);
		});
	}
	for (const [gid, info] of ctx.groups) {
		const b = sceneBounds(info.members);
		if (b) ctx.groupBox.set(gid, b);
		else ctx.groups.delete(gid);
	}
}

function stash(ctx: Ctx): void {
	if (!ctx.exact) return;
	const byId = indexCells(ctx.cells);
	for (const { cell, el, composite, extra } of ctx.pending) {
		const s = composite ? compositeCellSignature(cell, ctx.cells, byId) : compositeCellSignature(cell, [], byId);
		cell.attrs.mewdraw = JSON.stringify({ v: 1, o: packElement(el), s, ...extra });
	}
}

/** Serialise a scene as a draw.io file: `<mxfile>` with one page. */
export function toDrawio(scene: Scene, options: ToDrawioOptions = {}): string {
	const ctx: Ctx = {
		exact: options.exact !== false,
		scene,
		cells: [],
		emitted: new Set(),
		byId: new Map(scene.elements.map((e) => [e.id, e])),
		frames: new Set(scene.elements.filter((e) => e.type === "frame").map((e) => e.id)),
		groups: new Map(),
		groupBox: new Map(),
		tableRows: new Map(),
		pending: [],
	};
	collectGroups(scene, ctx);
	for (const el of scene.elements) emitElement(el, ctx);
	stash(ctx);
	const model = modelXml(ctx.cells, { background: scene.settings.background, grid: scene.settings.grid });
	const body = options.compressed ? compressDiagram(model) : model;
	return `<mxfile host="mewdraw" agent="Mewdraw" version="24.0.0" type="device"><diagram id="mewdraw-page-1" name="Page-1">${body}</diagram></mxfile>`;
}
