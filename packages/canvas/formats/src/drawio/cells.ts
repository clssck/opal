/**
 * mxGraphModel cells: the in-memory form shared by the draw.io exporter and importer, XML (de)serialisation,
 * compressed-diagram coding and the change signature used for lossless re-import.
 *
 * Compression (Graph.js:3842 `Graph.compress`, :3860 `Graph.decompress`): encodeURIComponent(xml) ->
 * raw deflate (pako.deflateRaw) -> base64. Decompression reverses it and then strips control characters.
 */
import { base64Decode, base64Encode, hashHex, utf8Decode, utf8Encode } from "../util/bytes";
import { type XmlNode, escapeAttr, firstChild } from "../util/xml";
import { rawCompress, rawDecompress } from "../util/zlib";
import { normalizeStyle } from "./style";

type Pt = [number, number];

export interface Geometry {
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	relative?: boolean;
	points?: Pt[];
	sourcePoint?: Pt;
	targetPoint?: Pt;
}

export interface Cell {
	id: string;
	/** Label. HTML when the style has `html=1`. */
	value: string;
	style: string;
	kind: "vertex" | "edge" | "layer";
	parent: string;
	source?: string;
	target?: string;
	geometry?: Geometry;
	visible: boolean;
	/** Extra attributes of an `<object>` wrapper (custom properties). `mewdraw` holds the Mewdraw payload. */
	attrs: Record<string, string>;
}

export function newCell(partial: Pick<Cell, "id" | "kind" | "parent"> & Partial<Cell>): Cell {
	return { value: "", style: "", visible: true, attrs: {}, ...partial };
}

function fmt(n: number): string {
	return String(Math.round(n * 1000) / 1000);
}

function point(p: Pt, as?: string): string {
	return `<mxPoint x="${fmt(p[0])}" y="${fmt(p[1])}"${as ? ` as="${as}"` : ""}/>`;
}

function geometryXml(cell: Cell): string {
	const g = cell.geometry;
	if (!g) return "";
	if (cell.kind === "edge" || g.relative) {
		let inner = "";
		if (g.sourcePoint) inner += point(g.sourcePoint, "sourcePoint");
		if (g.targetPoint) inner += point(g.targetPoint, "targetPoint");
		if (g.points && g.points.length > 0)
			inner += `<Array as="points">${g.points.map((p) => point(p)).join("")}</Array>`;
		return `<mxGeometry relative="1" as="geometry">${inner}</mxGeometry>`;
	}
	const parts = [
		g.x !== undefined && g.x !== 0 ? ` x="${fmt(g.x)}"` : "",
		g.y !== undefined && g.y !== 0 ? ` y="${fmt(g.y)}"` : "",
		g.width !== undefined ? ` width="${fmt(g.width)}"` : "",
		g.height !== undefined ? ` height="${fmt(g.height)}"` : "",
	];
	return `<mxGeometry${parts.join("")} as="geometry"/>`;
}

export function cellXml(cell: Cell): string {
	const wrapped = Object.keys(cell.attrs).length > 0;
	const flags =
		(cell.kind === "vertex" ? ' vertex="1"' : cell.kind === "edge" ? ' edge="1"' : "") +
		` parent="${escapeAttr(cell.parent)}"` +
		(cell.source ? ` source="${escapeAttr(cell.source)}"` : "") +
		(cell.target ? ` target="${escapeAttr(cell.target)}"` : "") +
		(cell.visible ? "" : ' visible="0"');
	const style = cell.style ? ` style="${escapeAttr(cell.style)}"` : "";
	const geometry = geometryXml(cell);
	const inner = geometry ? `>${geometry}</mxCell>` : "/>";
	if (wrapped) {
		const attrs = Object.entries(cell.attrs)
			.map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
			.join("");
		return `<object label="${escapeAttr(cell.value)}" id="${escapeAttr(cell.id)}"${attrs}><mxCell${style}${flags}${inner}</object>`;
	}
	return `<mxCell id="${escapeAttr(cell.id)}"${cell.value ? ` value="${escapeAttr(cell.value)}"` : ""}${style}${flags}${inner}`;
}

export interface ModelAttrs {
	background: string;
	grid: number | null;
}

export function modelXml(cells: readonly Cell[], model: ModelAttrs): string {
	const attrs =
		`dx="0" dy="0" grid="${model.grid === null ? 0 : 1}" gridSize="${model.grid ?? 10}" guides="1" tooltips="1" connect="1" ` +
		`arrows="1" fold="1" page="0" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0" background="${escapeAttr(model.background)}"`;
	return `<mxGraphModel ${attrs}><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.map(cellXml).join("")}</root></mxGraphModel>`;
}

export function compressDiagram(xml: string): string {
	return base64Encode(rawCompress(utf8Encode(encodeURIComponent(xml))));
}

/** Inverse of `compressDiagram`; control characters other than tab/newline/CR are removed like `Graph.zapGremlins`. */
export function decompressDiagram(text: string): string {
	const inflated = utf8Decode(rawDecompress(base64Decode(text.trim())));
	// oxlint-disable-next-line no-control-regex -- mirrors draw.io's Graph.zapGremlins
	return decodeURIComponent(inflated).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
}

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

function numAttr(node: XmlNode, name: string): number | undefined {
	const raw = node.attrs[name];
	if (raw === undefined || raw === "") return undefined;
	const n = Number(raw);
	return Number.isFinite(n) ? n : undefined;
}

function pointOf(node: XmlNode): Pt {
	return [numAttr(node, "x") ?? 0, numAttr(node, "y") ?? 0];
}

function parseGeometry(node: XmlNode): Geometry {
	const g: Geometry = {};
	for (const key of ["x", "y", "width", "height"] as const) {
		const v = numAttr(node, key);
		if (v !== undefined) g[key] = v;
	}
	if (node.attrs.relative === "1") g.relative = true;
	for (const child of node.children) {
		if (child.name === "mxPoint") {
			if (child.attrs.as === "sourcePoint") g.sourcePoint = pointOf(child);
			else if (child.attrs.as === "targetPoint") g.targetPoint = pointOf(child);
		} else if (child.name === "Array" && child.attrs.as === "points") {
			g.points = child.children.filter((c) => c.name === "mxPoint").map(pointOf);
		}
	}
	return g;
}

const WRAPPERS = ["object", "UserObject", "XMLNode"];

/** Read the cells under `<root>` of an mxGraphModel element, in document order. */
export function parseCells(model: XmlNode): Cell[] {
	const root = firstChild(model, "root");
	if (!root) throw new Error("mxGraphModel has no <root>");
	const cells: Cell[] = [];
	for (const node of root.children) {
		let cellNode: XmlNode | undefined;
		let id: string | undefined;
		let value: string | undefined;
		const attrs: Record<string, string> = {};
		if (node.name === "mxCell") {
			cellNode = node;
			id = node.attrs.id;
			value = node.attrs.value;
		} else if (WRAPPERS.includes(node.name)) {
			cellNode = firstChild(node, "mxCell");
			id = node.attrs.id;
			value = node.attrs.label ?? "";
			for (const [k, v] of Object.entries(node.attrs)) if (k !== "id" && k !== "label") attrs[k] = v;
		}
		if (!cellNode || id === undefined) continue;
		const geometryNode = firstChild(cellNode, "mxGeometry");
		const kind: Cell["kind"] =
			cellNode.attrs.vertex === "1" ? "vertex" : cellNode.attrs.edge === "1" ? "edge" : "layer";
		cells.push({
			id,
			value: value ?? "",
			style: cellNode.attrs.style ?? "",
			kind,
			parent: cellNode.attrs.parent ?? "",
			...(cellNode.attrs.source ? { source: cellNode.attrs.source } : {}),
			...(cellNode.attrs.target ? { target: cellNode.attrs.target } : {}),
			...(geometryNode ? { geometry: parseGeometry(geometryNode) } : {}),
			visible: cellNode.attrs.visible !== "0" && attrs.visible !== "0",
			attrs,
		});
	}
	return cells;
}

// ---------------------------------------------------------------------------------------------
// Absolute geometry and signatures
// ---------------------------------------------------------------------------------------------

export type CellIndex = Map<string, Cell>;

export function indexCells(cells: readonly Cell[]): CellIndex {
	return new Map(cells.map((c) => [c.id, c]));
}

/** Absolute position of the origin children are positioned against (sum of vertex-ancestor offsets). */
export function parentOrigin(cell: Cell, byId: CellIndex): Pt {
	let x = 0;
	let y = 0;
	let parent = byId.get(cell.parent);
	const seen = new Set<string>();
	while (parent && parent.kind === "vertex" && !seen.has(parent.id)) {
		seen.add(parent.id);
		x += parent.geometry?.x ?? 0;
		y += parent.geometry?.y ?? 0;
		parent = byId.get(parent.parent);
	}
	return [x, y];
}

/** Absolute box of a vertex. */
export function vertexBox(cell: Cell, byId: CellIndex): { x: number; y: number; w: number; h: number } {
	const [ox, oy] = parentOrigin(cell, byId);
	const g = cell.geometry ?? {};
	return { x: ox + (g.x ?? 0), y: oy + (g.y ?? 0), w: g.width ?? 0, h: g.height ?? 0 };
}

function r3(n: number): number {
	return Math.round(n * 1000) / 1000;
}

/**
 * Signature of everything Mewdraw reads from a cell, in absolute coordinates. Edges also sign the boxes of
 * their terminals because draw.io re-routes them when a terminal moves.
 */
export function cellSignature(cell: Cell, byId: CellIndex): string {
	const [ox, oy] = parentOrigin(cell, byId);
	const g = cell.geometry ?? {};
	const abs = (p: Pt | undefined) => (p ? [r3(p[0] + ox), r3(p[1] + oy)] : null);
	const terminal = (id: string | undefined) => {
		const t = id ? byId.get(id) : undefined;
		if (!t || t.kind !== "vertex") return null;
		const b = vertexBox(t, byId);
		return [t.id, r3(b.x), r3(b.y), r3(b.w), r3(b.h)];
	};
	const parts = [
		cell.kind,
		cell.value,
		normalizeStyle(cell.style),
		cell.parent,
		cell.kind === "vertex" ? [r3((g.x ?? 0) + ox), r3((g.y ?? 0) + oy), r3(g.width ?? 0), r3(g.height ?? 0)] : null,
		cell.kind === "edge"
			? [
					(g.points ?? []).map(abs),
					abs(g.sourcePoint),
					abs(g.targetPoint),
					terminal(cell.source),
					terminal(cell.target),
				]
			: null,
	];
	return hashHex(JSON.stringify(parts));
}

/** Every cell nested below `cell`, depth first in document order. Independent of how parents and children are ordered in the file. */
export function descendantsOf(cell: Cell, cells: readonly Cell[]): Cell[] {
	const children = new Map<string, Cell[]>();
	for (const c of cells) {
		const siblings = children.get(c.parent);
		if (siblings) siblings.push(c);
		else children.set(c.parent, [c]);
	}
	const out: Cell[] = [];
	const seen = new Set([cell.id]);
	const visit = (id: string): void => {
		for (const c of children.get(id) ?? []) {
			if (seen.has(c.id)) continue;
			seen.add(c.id);
			out.push(c);
			visit(c.id);
		}
	};
	visit(cell.id);
	return out;
}

/** Signature of a cell plus all cells nested inside it (tables, containers). */
export function compositeCellSignature(cell: Cell, cells: readonly Cell[], byId: CellIndex): string {
	return hashHex(
		[cellSignature(cell, byId), ...descendantsOf(cell, cells).map((c) => cellSignature(c, byId))].join("|"),
	);
}
