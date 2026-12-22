import {
	type ArrowHead,
	type Binding,
	type ConnectorElement,
	createScene,
	DEFAULT_STYLE,
	type Element,
	type FrameElement,
	normalizeLinear,
	type Roughness,
	type Scene,
	type ShapeElement,
	type ShapeKind,
	type Style,
	type TableColumn,
	type TableElement,
	type Vec2,
} from "@opal/canvas-model";
import { anchorPoint, type Rect, rowAnchorY, SPACING, TABLE_MIN_W, tableHeight } from "./geometry";
import { layoutLineage } from "./layout-lineage";
import { layoutErd } from "./layout-erd";
import {
	type MewdrawSpec,
	type NodeKind,
	type RelationshipEdge,
	type SpecNode,
	type SpecView,
	TABLE_KINDS,
} from "./types";

export interface SceneOptions {
	/** `lineage`: nodes and dependencies, left to right. `erd`: tables with columns and relationships. */
	view: "lineage" | "erd";
	/** Id of an entry in `spec.views`: restricts the diagram to that subset and applies its layout hints. */
	subset?: string;
	/** Defaults to 0 (clean lines), which suits generated diagrams. */
	roughness?: Roughness;
	/** ERD only: `grid` (default) draws tables without relationships below the connected part, `omit` leaves them out. */
	isolated?: "grid" | "omit";
}

interface KindLook {
	shape: ShapeKind;
	fill: string;
	stroke: string;
	/** Share of the shape's width available to its label; wider shapes are needed for narrower label areas. */
	labelFit: number;
	radius?: number;
}

/** Shape and colour per node kind in the lineage view. */
const LOOK: Record<NodeKind, KindLook> = {
	source: { shape: "cylinder", fill: "#e7f5ff", stroke: "#1971c2", labelFit: 1 },
	seed: { shape: "document", fill: "#ebfbee", stroke: "#2f9e44", labelFit: 1 },
	model: { shape: "rectangle", fill: "#f8f9fa", stroke: "#495057", labelFit: 1 },
	snapshot: { shape: "parallelogram", fill: "#f3f0ff", stroke: "#6741d9", labelFit: 0.85 },
	semantic_model: { shape: "note", fill: "#e6fcf5", stroke: "#0ca678", labelFit: 1 },
	metric: { shape: "rectangle", fill: "#fff9db", stroke: "#f08c00", labelFit: 1, radius: 28 },
	exposure: { shape: "ellipse", fill: "#fff4e6", stroke: "#e8590c", labelFit: 0.72 },
};

/** Lineage column for nodes that declare no group and a spec that declares no groups at all. */
const KIND_ORDER: Record<NodeKind, number> = {
	source: 0,
	seed: 0,
	snapshot: 1,
	model: 2,
	semantic_model: 3,
	metric: 3,
	exposure: 4,
};
const KIND_LABEL: Record<NodeKind, string> = {
	source: "Sources",
	seed: "Seeds",
	snapshot: "Snapshots",
	model: "Models",
	semantic_model: "Semantic models",
	metric: "Metrics",
	exposure: "Exposures",
};

const LINE = "#495057";
const FONT_PX = 16;
const GLYPH_W = 8.4;

/**
 * Convert a validated spec into a Mewdraw scene. Ids are derived from spec ids, so converting the
 * same spec twice yields the same element ids.
 */
export function specToScene(spec: MewdrawSpec, options: SceneOptions): Scene {
	const view = options.subset === undefined ? undefined : findView(spec, options.subset);
	const nodes = spec.nodes.filter((n) => inView(n, view));
	const scene = createScene();
	scene.elements =
		options.view === "lineage" ? lineageElements(spec, nodes, view, options) : erdElements(spec, nodes, view, options);
	return scene;
}

function findView(spec: MewdrawSpec, id: string): SpecView {
	const view = spec.views?.find((v) => v.id === id);
	if (!view) {
		const known = spec.views?.map((v) => v.id).join(", ") || "none";
		throw new Error(`unknown view ${JSON.stringify(id)}; the spec defines: ${known}`);
	}
	return view;
}

function inView(node: SpecNode, view: SpecView | undefined): boolean {
	const f = view?.include;
	if (!f) return true;
	if (f.nodes && !f.nodes.includes(node.id)) return false;
	if (f.groups && !(node.group !== undefined && f.groups.includes(node.group))) return false;
	if (f.kinds && !f.kinds.includes(node.kind)) return false;
	if (f.tags && !(node.tags ?? []).some((t) => f.tags!.includes(t))) return false;
	return true;
}

function styleOf(options: SceneOptions, over: Partial<Style>): Style {
	return { ...DEFAULT_STYLE, roughness: options.roughness ?? 0, fontFamily: "sans", fontSize: FONT_PX, ...over };
}

function base(id: string, box: Rect, style: Style): Omit<ShapeElement, "type" | "shape"> {
	return { id, x: box.x, y: box.y, w: box.w, h: box.h, angle: 0, style, groupIds: [], locked: false, version: 1 };
}

const displayName = (n: SpecNode): string => (n.version === undefined ? n.name : `${n.name} v${n.version}`);

// ---------------------------------------------------------------------------------------------
// Lineage
// ---------------------------------------------------------------------------------------------

function lineageElements(
	spec: MewdrawSpec,
	nodes: SpecNode[],
	view: SpecView | undefined,
	options: SceneOptions,
): Element[] {
	const spacing = SPACING[view?.layout?.spacing ?? "normal"];
	const declared = new Map(
		(spec.groups ?? []).map((g, i) => [g.id, { id: g.id, label: g.label, order: g.order ?? i }]),
	);
	const ungroupedOrder = Math.max(-1, ...[...declared.values()].map((g) => g.order)) + 1;
	const groups = new Map(declared);
	const groupOf = new Map<string, string>();
	for (const n of nodes) {
		if (n.group !== undefined) {
			groupOf.set(n.id, n.group);
			continue;
		}
		const implicit = declared.size === 0 ? `kind:${n.kind}` : "";
		groupOf.set(n.id, implicit);
		if (!groups.has(implicit)) {
			const label = declared.size === 0 ? KIND_LABEL[n.kind] : "Ungrouped";
			groups.set(implicit, { id: implicit, label, order: declared.size === 0 ? KIND_ORDER[n.kind] : ungroupedOrder });
		}
	}

	const nodeW = clamp(
		Math.max(8, ...nodes.map((n) => (displayName(n).length * GLYPH_W) / LOOK[n.kind].labelFit)) + 48,
		180,
		360,
	);
	const nodeH = 64;
	const ids = new Set(nodes.map((n) => n.id));
	const lineage = (spec.edges ?? []).flatMap((e) =>
		e.type === "lineage" && ids.has(e.from) && ids.has(e.to) ? [e] : [],
	);
	const placed = layoutLineage({
		nodes: [...nodes]
			.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
			.map((n) => ({ id: n.id, group: groupOf.get(n.id)! })),
		groups: [...groups.values()].map((g) => ({ id: g.id, order: g.order })),
		edges: lineage.map((e) => [e.from, e.to]),
		nodeW,
		nodeH,
		spacing,
	});

	const out: Element[] = [];
	const frameIds = new Map<string, string>();
	for (const [gid, rect] of placed.frames) {
		const frame: FrameElement = {
			...base(
				`spec:group:${gid}`,
				rect,
				styleOf(options, {
					stroke: "#ced4da",
					strokeStyle: "dashed",
					strokeWidth: 1.5,
					radius: 12,
					fontSize: 18,
					textColor: "#868e96",
				}),
			),
			type: "frame",
			name: groups.get(gid)!.label,
		};
		frameIds.set(gid, frame.id);
		out.push(frame);
	}

	const box = (id: string): Rect => {
		const p = placed.nodes.get(id)!;
		return { x: p.x, y: p.y, w: nodeW, h: nodeH };
	};
	const columns = (id: string): number => placed.column.get(id)!;
	// Rows sit half a row gap (14 * spacing) below the lane lines at multiples of rowPitch; see layoutLineage.
	for (const e of lineage) {
		const a = box(e.from);
		const b = box(e.to);
		const start: Vec2 = anchorPoint(a, [1, 0.5]);
		const end: Vec2 = anchorPoint(b, [0, 0.5]);
		const laneY = b.y - 14 * spacing;
		out.push(
			connector(`spec:lineage:${e.from}>${e.to}`, routeLineage(start, end, columns(e.to) - columns(e.from), laneY), {
				start: { elementId: `spec:node:${e.from}`, anchor: [1, 0.5], gap: 0 },
				end: { elementId: `spec:node:${e.to}`, anchor: [0, 0.5], gap: 0 },
				startHead: "none",
				endHead: "arrow",
				style: styleOf(options, { stroke: "#868e96", strokeWidth: 1.5 }),
			}),
		);
	}

	for (const n of nodes) {
		const look = LOOK[n.kind];
		const ephemeral = n.materialization === "ephemeral";
		const detail = n.kind === "source" ? n.schema : (n.materialization ?? n.detail ?? n.kind.replace("_", " "));
		const shape: ShapeElement = {
			...base(
				`spec:node:${n.id}`,
				box(n.id),
				styleOf(options, {
					stroke: look.stroke,
					fill: look.fill,
					fillStyle: "solid",
					strokeStyle: ephemeral ? "dashed" : "solid",
					radius: look.radius ?? 8,
					fontSize: 15,
				}),
			),
			type: "shape",
			shape: look.shape,
			label: { text: detail ? `${displayName(n)}\n${detail}` : displayName(n), position: "center" },
			data: { spec: { id: n.id, kind: n.kind } },
		};
		const frameId = frameIds.get(groupOf.get(n.id)!);
		if (frameId) shape.frameId = frameId;
		out.push(shape);
	}
	return out;
}

/**
 * Route from the right edge of a node to the left edge of another. Neighbouring columns get a
 * plain elbow. Anything else leaves through the channel just right of the source, runs along the
 * free lane directly above the target's row (`laneY`, which no node occupies) and enters through
 * the channel just left of the target, so long edges never cross the nodes in between.
 */
function routeLineage(start: Vec2, end: Vec2, columns: number, laneY: number): Vec2[] {
	const [sx, sy] = start;
	const [ex, ey] = end;
	if (columns === 1) {
		if (sy === ey) return [start, end];
		const mx = (sx + ex) / 2;
		return [start, [mx, sy], [mx, ey], end];
	}
	const out = sx + 20;
	const into = ex - 20;
	return [start, [out, sy], [out, laneY], [into, laneY], [into, ey], end];
}

// ---------------------------------------------------------------------------------------------
// ERD
// ---------------------------------------------------------------------------------------------

function erdElements(
	spec: MewdrawSpec,
	nodes: SpecNode[],
	view: SpecView | undefined,
	options: SceneOptions,
): Element[] {
	const spacing = SPACING[view?.layout?.spacing ?? "normal"];
	const direction = view?.layout?.direction ?? "LR";
	const candidates = new Map<string, SpecNode>();
	for (const n of nodes) {
		if (TABLE_KINDS.includes(n.kind) && n.materialization !== "ephemeral") candidates.set(n.id, n);
	}
	const relationships = (spec.edges ?? []).flatMap((e) =>
		e.type === "relationship" && candidates.has(e.from.node) && candidates.has(e.to.node) ? [e] : [],
	);
	const related = new Set(relationships.flatMap((e) => [e.from.node, e.to.node]));
	const fkColumns = new Map<string, Set<string>>();
	for (const e of relationships) {
		const set = fkColumns.get(e.from.node) ?? new Set<string>();
		for (const c of e.from.columns) set.add(c);
		fkColumns.set(e.from.node, set);
	}

	// Tables with no columns and no relationship carry nothing to draw (ephemeral-like or undocumented).
	const tables = [...candidates.values()].filter((n) => (n.columns?.length ?? 0) > 0 || related.has(n.id));
	const metrics = tables.map((n) => ({ node: n, cols: tableColumns(n, fkColumns.get(n.id)) }));
	const sized = metrics.map(({ node, cols }) => ({
		id: node.id,
		w: tableWidth(node, cols),
		h: tableHeight(cols.length),
	}));
	const positions = layoutErd({
		tables: [...sized].sort((a, b) => a.id.localeCompare(b.id)),
		edges: relationships.map((e) => [e.from.node, e.to.node]),
		direction,
		spacing,
		isolated: options.isolated ?? "grid",
	});

	const boxes = new Map<string, Rect>();
	const out: Element[] = [];
	for (const { node, cols } of metrics) {
		const pos = positions.get(node.id);
		if (!pos) continue;
		const size = sized.find((s) => s.id === node.id)!;
		const rect = { x: pos.x, y: pos.y, w: size.w, h: size.h };
		boxes.set(node.id, rect);
		const look = LOOK[node.kind];
		const table: TableElement = {
			...base(
				`spec:table:${node.id}`,
				rect,
				styleOf(options, { stroke: look.stroke, fill: "#ffffff", fillStyle: "solid", radius: 6, fontSize: 14 }),
			),
			type: "table",
			name: displayName(node),
			columns: cols,
			data: { spec: { id: node.id, kind: node.kind } },
		};
		if (node.schema) table.schema = node.schema;
		out.push(table);
	}

	for (const e of relationships) {
		const from = boxes.get(e.from.node);
		const to = boxes.get(e.to.node);
		if (!from || !to) continue;
		out.push(relationshipConnector(spec, e, from, to, options));
	}
	return out;
}

function tableColumns(node: SpecNode, fks: Set<string> | undefined): TableColumn[] {
	return (node.columns ?? []).map((c) => {
		const isFk = c.key === "fk" || c.key === "pk-fk" || fks?.has(c.name) === true;
		const isPk = c.key === "pk" || c.key === "pk-fk";
		const col: TableColumn = { name: c.name };
		if (c.data_type) col.dataType = c.data_type;
		if (isPk && isFk) col.key = "pk-fk";
		else if (isPk) col.key = "pk";
		else if (isFk) col.key = "fk";
		if (c.nullable !== undefined) col.nullable = c.nullable;
		const note = c.description?.split("\n")[0]?.trim();
		if (note) col.note = note.length > 140 ? `${note.slice(0, 139)}\u2026` : note;
		return col;
	});
}

function tableWidth(node: SpecNode, cols: TableColumn[]): number {
	const rows = Math.max(0, ...cols.map((c) => c.name.length * 8 + (c.dataType?.length ?? 0) * 7.2 + 84));
	const header = displayName(node).length * 9.5 + 40;
	return Math.round(clamp(Math.max(rows, header), TABLE_MIN_W, 480));
}

function relationshipConnector(
	spec: MewdrawSpec,
	e: RelationshipEdge,
	from: Rect,
	to: Rect,
	options: SceneOptions,
): ConnectorElement {
	const fromNode = spec.nodes.find((n) => n.id === e.from.node)!;
	const toNode = spec.nodes.find((n) => n.id === e.to.node)!;
	const fromY = rowAnchorY(columnIndex(fromNode, e.from.columns[0]!), fromNode.columns!.length);
	const toY = rowAnchorY(columnIndex(toNode, e.to.columns[0]!), toNode.columns!.length);

	let sides: [number, number];
	if (from.x + from.w + 20 <= to.x) sides = [1, 0];
	else if (to.x + to.w + 20 <= from.x) sides = [0, 1];
	else sides = [1, 1];
	const startAnchor: Vec2 = [sides[0], fromY];
	const endAnchor: Vec2 = [sides[1], toY];
	const s = anchorPoint(from, startAnchor);
	const t = anchorPoint(to, endAnchor);
	let points: Vec2[];
	if (sides[0] !== sides[1]) {
		const mx = (s[0] + t[0]) / 2;
		points = s[1] === t[1] ? [s, t] : [s, [mx, s[1]], [mx, t[1]], t];
	} else {
		const out = Math.max(from.x + from.w, to.x + to.w) + 28;
		points = [s, [out, s[1]], [out, t[1]], t];
	}

	const inferred = e.origin === "inferred";
	const ambiguous = e.ambiguous === true;
	const labels: string[] = [];
	if (e.from.columns.length > 1) labels.push(`(${e.from.columns.join(", ")})`);
	if (inferred && e.confidence !== undefined) labels.push(`inferred ${Math.round(e.confidence * 100)}%`);
	// One of several mutually exclusive candidate targets: dotted (not dashed) and marked `?`, with the selecting value when known.
	if (ambiguous)
		labels.push(
			e.discriminator
				? `? ${e.discriminator.column}${e.discriminator.value === undefined ? "" : `=${e.discriminator.value}`}`
				: "?",
		);
	const heads = crowsFoot(e);
	return connector(
		`spec:rel:${e.from.node}.${e.from.columns.join("+")}>${e.to.node}.${e.to.columns.join("+")}`,
		points,
		{
			start: { elementId: `spec:table:${e.from.node}`, anchor: startAnchor, gap: 0 },
			end: { elementId: `spec:table:${e.to.node}`, anchor: endAnchor, gap: 0 },
			startHead: heads.start,
			endHead: heads.end,
			style: styleOf(options, {
				stroke: inferred ? "#e8590c" : LINE,
				strokeWidth: 1.5,
				strokeStyle: ambiguous ? "dotted" : inferred ? "dashed" : "solid",
				fontSize: 12,
			}),
			label: labels.length ? { text: labels.join(" \u00b7 "), position: "center" } : undefined,
			data: {
				spec: {
					origin: e.origin,
					from: e.from,
					to: e.to,
					...(e.confidence === undefined ? {} : { confidence: e.confidence }),
					...(ambiguous ? { ambiguous: true } : {}),
					...(e.discriminator === undefined ? {} : { discriminator: e.discriminator }),
				},
			},
		},
	);
}

function columnIndex(node: SpecNode, column: string): number {
	return node.columns!.findIndex((c) => c.name === column);
}

/**
 * Crow's foot heads for the two ends of a relationship. The head at an end says how many rows of
 * that end's table relate to one row of the other table: many-to-one reads `zero-or-many` at the
 * foreign key table and `one-only` / `zero-or-one` at the referenced table.
 */
export function crowsFoot(e: Pick<RelationshipEdge, "cardinality" | "from_optional" | "to_optional">): {
	start: ArrowHead;
	end: ArrowHead;
} {
	const [fromSide, toSide] = e.cardinality.split("-to-") as ["one" | "many", "one" | "many"];
	const fromOptional = e.from_optional ?? true;
	const toOptional = e.to_optional ?? true;
	return { start: head(fromSide, fromOptional), end: head(toSide, toOptional) };
}

function head(side: "one" | "many", optional: boolean): ArrowHead {
	if (side === "many") return optional ? "zero-or-many" : "one-or-many";
	return optional ? "zero-or-one" : "one-only";
}

// ---------------------------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------------------------

interface ConnectorParts {
	start: Binding;
	end: Binding;
	startHead: ArrowHead;
	endHead: ArrowHead;
	style: Style;
	label?: ConnectorElement["label"] | undefined;
	data?: Record<string, unknown>;
}

function connector(id: string, absolute: readonly Vec2[], parts: ConnectorParts): ConnectorElement {
	const line = normalizeLinear(absolute);
	const el: ConnectorElement = {
		...base(id, line, parts.style),
		type: "connector",
		points: line.points,
		routing: "elbow",
		start: parts.start,
		end: parts.end,
		startHead: parts.startHead,
		endHead: parts.endHead,
	};
	if (parts.label) el.label = parts.label;
	if (parts.data) el.data = parts.data;
	return el;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}
