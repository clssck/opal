/**
 * Mermaid -> Mewdraw scene. Lives behind its own entry (`@opal/canvas-formats/mermaid-import`) because dagre,
 * which lays the diagram out, is by far the largest dependency of this package and most sessions never import Mermaid.
 *
 * Flowcharts become shapes and connectors (subgraphs become frames); ER diagrams become tables joined by crow's-foot
 * connectors. Nothing here runs Mermaid itself: `parse.ts` reads the supported syntax subset and dagre assigns positions.
 */
import { type EdgeLabel, type GraphLabel, graphlib, layout, type NodeLabel } from "@dagrejs/dagre";
import {
	type ArrowHead,
	type Asset,
	type ConnectorElement,
	type FrameElement,
	type ImageElement,
	type Scene,
	type ShapeElement,
	type ShapeKind,
	type Style,
	type TableElement,
	type Vec2,
	DEFAULT_STYLE,
	createScene,
	newId,
	normalizeLinear,
} from "@opal/canvas-model";
import { type Pt, perimeterPoint } from "../common/geometry";
import { measureText } from "../util/text";
import { type Direction, type ErGraph, type FlowGraph, type FlowNode, type NodeStyle, parseMermaid } from "./parse";

const FONT_SIZE = 16;
const FRAME_PADDING = 20;
const TABLE_HEADER_H = 34;
const TABLE_ROW_H = 26;
const TABLE_MIN_W = 160;
const TABLE_MAX_W = 480;

/** Diagram style: clean lines and the UI font, so imported diagrams look like the Mermaid source rather than a sketch. */
const BASE_STYLE: Style = { ...DEFAULT_STYLE, roughness: 0, fontFamily: "sans", fontSize: FONT_SIZE };

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function hexColor(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	if (value === "none" || value === "transparent") return "transparent";
	if (!HEX.test(value)) return undefined;
	if (value.length === 4 || value.length === 5)
		return `#${value
			.slice(1)
			.split("")
			.map((c) => c + c)
			.join("")}`;
	return value.toLowerCase();
}

function applyNodeStyle(style: Style, from: NodeStyle): Style {
	const fill = hexColor(from.fill);
	const stroke = hexColor(from.stroke);
	const color = hexColor(from.color);
	const next = { ...style };
	if (fill !== undefined) {
		next.fill = fill;
		next.fillStyle = fill === "transparent" ? "none" : "solid";
	}
	if (stroke !== undefined) next.stroke = stroke;
	if (color !== undefined) next.textColor = color;
	if (from.strokeWidth !== undefined) next.strokeWidth = from.strokeWidth;
	return next;
}

const ICON_SIDE = 56;
const ICON_LABEL_ROOM = 28;
const ICON_MIN_W = 96;
/** Widest an icon may be drawn: a square icon is ICON_SIDE across, a wordmark (a logo several times wider than tall) gets more so it stays legible. */
const ICON_WIDE = 88;
const ICON_LABEL_WRAP = 120;

interface Size {
	w: number;
	h: number;
}

function nodeSize(node: FlowNode): Size {
	const t = measureText(node.text, "sans", FONT_SIZE);
	switch (node.shape) {
		case "ellipse": {
			const d = Math.max(60, t.width * 1.35 + 30, t.height * 1.6 + 24);
			return { w: d, h: Math.max(48, t.height * 1.6 + 24) };
		}
		case "diamond":
			return { w: Math.max(90, t.width * 1.7 + 30), h: Math.max(64, t.height * 1.9 + 24) };
		case "hexagon":
			return { w: Math.max(96, t.width + 56), h: Math.max(48, t.height + 24) };
		case "cylinder":
			return { w: Math.max(80, t.width + 32), h: Math.max(64, t.height + 44) };
		case "parallelogram":
			return { w: Math.max(100, t.width + 56), h: Math.max(44, t.height + 20) };
		case "note":
			return { w: Math.max(88, t.width + 40), h: Math.max(44, t.height + 20) };
		case "triangle":
			return { w: Math.max(100, t.width * 1.8 + 30), h: Math.max(80, t.height * 2 + 30) };
		case "document":
			return { w: Math.max(88, t.width + 32), h: Math.max(56, t.height + 36) };
		case "cloud":
			return { w: Math.max(110, t.width * 1.4 + 40), h: Math.max(70, t.height * 1.5 + 30) };
		default:
			return { w: Math.max(80, t.width + 32), h: Math.max(44, t.height + 20) };
	}
}

function outlineOf(el: ShapeElement | TableElement | ImageElement): "rect" | "ellipse" | "diamond" {
	if (el.type === "shape" && el.shape === "ellipse") return "ellipse";
	if (el.type === "shape" && el.shape === "diamond") return "diamond";
	return "rect";
}

/**
 * Layout box of a node that shows an icon: the picture with room for its label above and below, so the picture sits at
 * the centre. The renderer wraps an image's caption at 120 px, so a long or multi-line caption asks for more room.
 */
function iconNodeSize(node: FlowNode): Size {
	const widths = node.text.split("\n").map((line) => measureText(line, "sans", FONT_SIZE).width);
	const lines = widths.reduce((sum, width) => sum + Math.max(1, Math.ceil(width / ICON_LABEL_WRAP)), 0);
	const room = ICON_LABEL_ROOM + (lines - 1) * FONT_SIZE * 1.25;
	return { w: Math.max(ICON_MIN_W, Math.min(ICON_LABEL_WRAP, Math.max(...widths)) + 16), h: ICON_SIDE + 2 * room };
}

/** The icon as an image element centred in the node's layout box, captioned below with the node text. */
function imageNode(
	node: FlowNode,
	r: { x0: number; y0: number; x1: number; y1: number },
	asset: Asset,
	size: Size,
	frameId: string | undefined,
): ImageElement {
	const k = Math.min(ICON_SIDE / Math.max(asset.height, 1), ICON_WIDE / Math.max(asset.width, 1));
	const w = Math.max(1, Math.round(asset.width * k));
	const h = Math.max(1, Math.round(asset.height * k));
	return {
		id: newId(),
		type: "image",
		assetId: asset.id,
		x: r.x0 + size.w / 2 - w / 2,
		y: r.y0 + size.h / 2 - h / 2,
		w,
		h,
		angle: 0,
		style: BASE_STYLE,
		groupIds: [],
		locked: false,
		version: 1,
		label: { text: node.text, position: "below" },
		...(frameId ? { frameId } : {}),
	};
}

export interface IconRequest {
	/** Node id as written in the Mermaid text. */
	id: string;
	label: string;
	/** The text of a `%% icon <id>: <name>` line for this node: the product or technology to look up instead of the label. */
	hint: string | undefined;
	shape: ShapeKind;
}

export interface MermaidImportOptions {
	/**
	 * Icon for a flowchart box, or undefined to keep the plain shape. Called once per box (decisions excluded) and
	 * may reject; a failing lookup leaves that box a shape. Equal `asset.source.iconKey`s share one asset.
	 */
	icon?: (request: IconRequest) => Promise<Asset | undefined>;
}

const ICON_HINT = /^\s*%%\s*icon\s+([^\s:]+)\s*:\s*(.+?)\s*$/i;
const MAX_ICON_LOOKUPS = 60;

/** `%% icon A: snowpipe` lines: which product a box is, as the author (or a model) knows it. */
function iconHints(text: string): Map<string, string> {
	const hints = new Map<string, string>();
	for (const line of text.split(/\r?\n/)) {
		const m = ICON_HINT.exec(line);
		if (m?.[1] && m[2]) hints.set(m[1], m[2]);
	}
	return hints;
}

async function resolveIcons(
	graph: FlowGraph,
	text: string,
	icon: NonNullable<MermaidImportOptions["icon"]>,
): Promise<Map<string, Asset>> {
	const hints = iconHints(text);
	const nodes = graph.nodes.filter((n) => n.shape !== "diamond").slice(0, MAX_ICON_LOOKUPS);
	const found = await Promise.all(
		nodes.map(async (n) => {
			try {
				return await icon({ id: n.id, label: n.text, hint: hints.get(n.id), shape: n.shape });
			} catch {
				return undefined;
			}
		}),
	);
	const byKey = new Map<string, Asset>();
	const out = new Map<string, Asset>();
	nodes.forEach((n, i) => {
		const asset = found[i];
		if (!asset) return;
		const key = asset.source?.iconKey;
		const shared = key ? byKey.get(key) : undefined;
		if (key && !shared) byKey.set(key, asset);
		out.set(n.id, shared ?? asset);
	});
	return out;
}

interface Placed {
	element: ShapeElement | TableElement | ImageElement;
	size: Size;
}

interface EdgeSpec {
	from: string;
	to: string;
	label?: string;
	dashed: boolean;
	thick: boolean;
	startHead: ArrowHead;
	endHead: ArrowHead;
}

function newGraph(direction: Direction) {
	const g = new graphlib.Graph<GraphLabel, NodeLabel, EdgeLabel>({ compound: true, multigraph: true });
	g.setGraph({ rankdir: direction, nodesep: 60, ranksep: 70, edgesep: 20, marginx: 0, marginy: 0 });
	g.setDefaultEdgeLabel(() => ({}));
	return g;
}

/** Route a connector from the dagre polyline, clipped to the node outlines (dagre clips to rectangles only). */
function connectorFor(
	spec: EdgeSpec,
	from: Placed,
	to: Placed,
	dagrePoints: readonly Pt[] | undefined,
): ConnectorElement {
	const centre = (p: Placed): Pt => [p.element.x + p.element.w / 2, p.element.y + p.element.h / 2];
	const inner = dagrePoints && dagrePoints.length > 2 ? dagrePoints.slice(1, -1) : [];
	const towardStart = inner[0] ?? centre(to);
	const towardEnd = inner[inner.length - 1] ?? centre(from);
	const a = perimeterPoint(outlineOf(from.element), from.element, towardStart);
	const b = perimeterPoint(outlineOf(to.element), to.element, towardEnd);
	const linear = normalizeLinear([a, ...inner, b] as Vec2[]);
	const style: Style = {
		...BASE_STYLE,
		strokeStyle: spec.dashed ? "dashed" : "solid",
		strokeWidth: spec.thick ? 4 : BASE_STYLE.strokeWidth,
	};
	return {
		id: newId(),
		type: "connector",
		...linear,
		angle: 0,
		style,
		groupIds: [],
		locked: false,
		version: 1,
		routing: "straight",
		start: { elementId: from.element.id, gap: 0 },
		end: { elementId: to.element.id, gap: 0 },
		startHead: spec.startHead,
		endHead: spec.endHead,
		...(spec.label ? { label: { text: spec.label } } : {}),
	};
}

function edgeLabelSize(label: string | undefined): Size {
	if (!label) return { w: 0, h: 0 };
	const t = measureText(label, "sans", FONT_SIZE);
	return { w: t.width + 12, h: t.height + 6 };
}

function flowchartScene(graph: FlowGraph, icons: ReadonlyMap<string, Asset>): Scene {
	const g = newGraph(graph.direction);
	const sizes = new Map<string, Size>();
	for (const node of graph.nodes) {
		const size = icons.has(node.id) ? iconNodeSize(node) : nodeSize(node);
		sizes.set(node.id, size);
		g.setNode(`n:${node.id}`, { width: size.w, height: size.h });
	}
	for (const sub of graph.subgraphs) g.setNode(`g:${sub.id}`, { width: 0, height: 0 });
	for (const sub of graph.subgraphs) if (sub.parent) g.setParent(`g:${sub.id}`, `g:${sub.parent}`);
	for (const node of graph.nodes) {
		if (!node.subgraph) continue;
		g.setParent(`n:${node.id}`, `g:${node.subgraph}`);
	}
	for (const sub of graph.subgraphs)
		if (g.children(`g:${sub.id}`).length === 0) g.setNode(`g:${sub.id}`, { width: 120, height: 60 });
	graph.edges.forEach((e, i) => {
		const l = edgeLabelSize(e.label);
		g.setEdge(`n:${e.from}`, `n:${e.to}`, { width: l.w, height: l.h, labelpos: "c" }, String(i));
	});
	layout(g);

	const scene = createScene();
	const frames = new Map<string, FrameElement>();
	const placed = new Map<string, Placed>();
	const rects = new Map<string, { x0: number; y0: number; x1: number; y1: number }>();

	const nodeRect = (node: FlowNode) => {
		const n = g.node(`n:${node.id}`);
		const s = sizes.get(node.id)!;
		return { x0: n.x! - s.w / 2, y0: n.y! - s.h / 2, x1: n.x! + s.w / 2, y1: n.y! + s.h / 2 };
	};
	const frameRect = (id: string): { x0: number; y0: number; x1: number; y1: number } => {
		const cached = rects.get(id);
		if (cached) return cached;
		const parts = [
			...graph.nodes.filter((n) => n.subgraph === id).map(nodeRect),
			...graph.subgraphs.filter((s) => s.parent === id).map((s) => frameRect(s.id)),
		];
		const own = g.node(`g:${id}`);
		if (parts.length === 0)
			parts.push({
				x0: own.x! - own.width / 2,
				y0: own.y! - own.height / 2,
				x1: own.x! + own.width / 2,
				y1: own.y! + own.height / 2,
			});
		const r = {
			x0: Math.min(...parts.map((p) => p.x0)) - FRAME_PADDING,
			y0: Math.min(...parts.map((p) => p.y0)) - FRAME_PADDING,
			x1: Math.max(...parts.map((p) => p.x1)) + FRAME_PADDING,
			y1: Math.max(...parts.map((p) => p.y1)) + FRAME_PADDING,
		};
		rects.set(id, r);
		return r;
	};

	// Subgraphs are declared parent-first by the parser, so frames always precede their members in z-order.
	for (const sub of graph.subgraphs) {
		const r = frameRect(sub.id);
		const parent = sub.parent ? frames.get(sub.parent) : undefined;
		const frame: FrameElement = {
			id: newId(),
			type: "frame",
			name: sub.title,
			x: r.x0,
			y: r.y0,
			w: r.x1 - r.x0,
			h: r.y1 - r.y0,
			angle: 0,
			style: BASE_STYLE,
			groupIds: [],
			locked: false,
			version: 1,
			...(parent ? { frameId: parent.id } : {}),
		};
		frames.set(sub.id, frame);
		scene.elements.push(frame);
	}

	for (const node of graph.nodes) {
		const r = nodeRect(node);
		const size = sizes.get(node.id)!;
		const frame = node.subgraph ? frames.get(node.subgraph) : undefined;
		const style = applyNodeStyle(
			{ ...BASE_STYLE, radius: node.radius === "pill" ? size.h / 2 : node.radius },
			node.style,
		);
		const icon = icons.get(node.id);
		const element: ShapeElement | ImageElement = icon
			? imageNode(node, r, icon, size, frame?.id)
			: {
					id: newId(),
					type: "shape",
					shape: node.shape,
					x: r.x0,
					y: r.y0,
					w: size.w,
					h: size.h,
					angle: 0,
					style,
					groupIds: [],
					locked: false,
					version: 1,
					label: { text: node.text },
					...(frame ? { frameId: frame.id } : {}),
				};
		if (icon) scene.assets[icon.id] = icon;
		placed.set(node.id, { element, size });
		scene.elements.push(element);
	}

	graph.edges.forEach((e, i) => {
		const from = placed.get(e.from);
		const to = placed.get(e.to);
		if (!from || !to) return;
		const points = g.edge(`n:${e.from}`, `n:${e.to}`, String(i)).points;
		const spec: EdgeSpec = {
			from: e.from,
			to: e.to,
			dashed: e.line === "dotted",
			thick: e.line === "thick",
			startHead: e.startHead,
			endHead: e.endHead,
			...(e.label ? { label: e.label } : {}),
		};
		scene.elements.push(
			connectorFor(
				spec,
				from,
				to,
				points?.map((p): Pt => [p.x, p.y]),
			),
		);
	});
	return scene;
}

function tableWidth(entity: ErGraph["entities"][number], title: string): number {
	let w = measureText(title, "sans", FONT_SIZE).width + 40;
	for (const c of entity.columns) {
		const row = [c.dataType, c.name, c.key === "pk-fk" ? "PK, FK" : c.key?.toUpperCase()].filter(Boolean).join("   ");
		w = Math.max(w, measureText(row, "sans", FONT_SIZE - 2).width + 28);
	}
	return Math.round(Math.min(TABLE_MAX_W, Math.max(TABLE_MIN_W, w)));
}

function erScene(graph: ErGraph): Scene {
	const g = newGraph(graph.direction);
	const sizes = new Map<string, Size>();
	for (const entity of graph.entities) {
		const title = entity.alias ?? entity.name;
		const size = { w: tableWidth(entity, title), h: TABLE_HEADER_H + Math.max(1, entity.columns.length) * TABLE_ROW_H };
		sizes.set(entity.name, size);
		g.setNode(`e:${entity.name}`, { width: size.w, height: size.h });
	}
	graph.relations.forEach((r, i) => {
		const l = edgeLabelSize(r.label);
		g.setEdge(`e:${r.from}`, `e:${r.to}`, { width: l.w, height: l.h, labelpos: "c" }, String(i));
	});
	layout(g);

	const scene = createScene();
	const placed = new Map<string, Placed>();
	for (const entity of graph.entities) {
		const size = sizes.get(entity.name)!;
		const n = g.node(`e:${entity.name}`);
		const element: TableElement = {
			id: newId(),
			type: "table",
			name: entity.alias ?? entity.name,
			columns: entity.columns,
			x: n.x! - size.w / 2,
			y: n.y! - size.h / 2,
			w: size.w,
			h: size.h,
			angle: 0,
			style: BASE_STYLE,
			groupIds: [],
			locked: false,
			version: 1,
		};
		placed.set(entity.name, { element, size });
		scene.elements.push(element);
	}
	graph.relations.forEach((r, i) => {
		const from = placed.get(r.from);
		const to = placed.get(r.to);
		if (!from || !to) return;
		const points = g.edge(`e:${r.from}`, `e:${r.to}`, String(i)).points;
		const spec: EdgeSpec = {
			from: r.from,
			to: r.to,
			dashed: !r.identifying,
			thick: false,
			startHead: r.fromHead,
			endHead: r.toHead,
			...(r.label ? { label: r.label } : {}),
		};
		scene.elements.push(
			connectorFor(
				spec,
				from,
				to,
				points?.map((p): Pt => [p.x, p.y]),
			),
		);
	});
	return scene;
}

/** Import an editable flowchart with explicit local assets, never a partial or best-effort diagram. */
export function fromFlowchart(text: string, icons: ReadonlyMap<string, Asset>): Scene {
	if (text.length > 64_000) throw new Error("Flowchart text exceeds 64,000 characters.");
	const graph = parseMermaid(text, true);
	if (graph.kind !== "flowchart" || !graph.nodes.length) throw new Error("Add at least one flowchart node.");
	const ids = new Set(graph.nodes.map((node) => node.id));
	for (const id of icons.keys()) {
		if (!ids.has(id)) throw new Error(`Icon refers to unknown node “${id}”.`);
	}
	return flowchartScene(graph, icons);
}

/**
 * Parse Mermaid `flowchart` / `graph` / `erDiagram` text and lay it out. Throws a readable error for other diagram types.
 * Colors other than hex values in `style` / `classDef` lines are ignored. With `options.icon`, flowchart boxes that name
 * a known product get that icon (see `MermaidImportOptions`); icon boxes are sized before layout, so spacing and the
 * bound connectors fit them.
 */
export async function fromMermaid(text: string, options: MermaidImportOptions = {}): Promise<Scene> {
	const graph = parseMermaid(text);
	const scene =
		graph.kind === "flowchart"
			? flowchartScene(graph, options.icon ? await resolveIcons(graph, text, options.icon) : new Map())
			: erScene(graph);
	if (scene.elements.length === 0) throw new Error("Mermaid diagram has no nodes");
	return scene;
}
