import { describe, expect, test } from "bun:test";
import type {
	ConnectorElement,
	Element,
	FrameElement,
	Scene,
	ShapeElement,
	TableElement,
	Vec2,
} from "@opal/canvas-model";
import { absolutePoints } from "@opal/canvas-model";
import {
	TABLE_HEADER_H as RENDER_HEADER_H,
	TABLE_MIN_W as RENDER_MIN_W,
	TABLE_ROW_H as RENDER_ROW_H,
	tableRowCenter,
} from "@opal/canvas-render";
import { type ArrowHead } from "@opal/canvas-model";
import { type MewdrawSpec, type RelationshipEdge, validateSpec, type ValidationResult } from "../src";
import { anchorPoint, TABLE_HEADER_H, TABLE_MIN_W, TABLE_ROW_H } from "../src/geometry";
import { crowsFoot, specToScene } from "../src/scene";
import { parseSpecYaml } from "../src/yaml";

async function loadFixture(name: string): Promise<MewdrawSpec> {
	const text = await Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).text();
	const result: ValidationResult = parseSpecYaml(text);
	if (!result.ok) throw new Error(result.errors.map((e) => `${e.path}: ${e.message}`).join("\n"));
	return result.spec;
}

const col = (name: string, key?: "pk" | "fk" | "pk-fk", data_type = "INTEGER") => ({
	name,
	data_type,
	...(key ? { key } : {}),
});

/** customers <- orders <- order_items -> products <- supplies, plus an unrelated table and an ephemeral model. */
function shop(): MewdrawSpec {
	return {
		mewdraw: "model/v1",
		title: "Shop",
		groups: [
			{ id: "staging", label: "Staging", order: 1 },
			{ id: "marts", label: "Marts", order: 2 },
		],
		nodes: [
			{
				id: "m.customers",
				name: "customers",
				kind: "model",
				group: "marts",
				columns: [col("customer_id", "pk"), col("name", undefined, "VARCHAR")],
			},
			{
				id: "m.orders",
				name: "orders",
				kind: "model",
				group: "marts",
				columns: [col("order_id", "pk"), col("placed_at", undefined, "TIMESTAMP"), col("customer_id", "fk")],
			},
			{
				id: "m.order_items",
				name: "order_items",
				kind: "model",
				group: "marts",
				columns: [col("order_item_id", "pk"), col("note", undefined, "VARCHAR"), col("order_id"), col("product_id")],
			},
			{
				id: "m.products",
				name: "products",
				kind: "model",
				group: "marts",
				columns: [col("product_id", "pk"), col("sku", undefined, "VARCHAR")],
			},
			{
				id: "m.supplies",
				name: "supplies",
				kind: "model",
				group: "marts",
				columns: [col("supply_id", "pk"), col("product_id", "fk")],
			},
			{ id: "m.audit", name: "audit", kind: "model", group: "staging", columns: [col("id", "pk")] },
			{ id: "m.eph", name: "eph", kind: "model", group: "staging", materialization: "ephemeral", columns: [col("id")] },
			{ id: "e.dash", name: "dash", kind: "exposure", group: "marts" },
		],
		edges: [
			{ type: "lineage", from: "m.audit", to: "m.orders" },
			{ type: "lineage", from: "m.customers", to: "m.orders" },
			{ type: "lineage", from: "m.orders", to: "m.order_items" },
			{ type: "lineage", from: "m.products", to: "m.order_items" },
			{ type: "lineage", from: "m.order_items", to: "e.dash" },
			rel("m.orders", ["customer_id"], "m.customers", ["customer_id"], "dbt_test"),
			rel("m.order_items", ["order_id"], "m.orders", ["order_id"], "dbt_test"),
			{
				...rel("m.order_items", ["product_id"], "m.products", ["product_id"], "inferred"),
				confidence: 0.8,
				reason: "join in order_items.sql",
			},
			rel("m.supplies", ["product_id"], "m.products", ["product_id"], "constraint"),
		],
		views: [
			{ id: "marts", label: "Marts only", include: { groups: ["marts"], kinds: ["model"] } },
			{ id: "tb", include: { nodes: ["m.customers", "m.orders"] }, layout: { direction: "TB", spacing: "loose" } },
		],
	};
}

function rel(
	from: string,
	fromCols: string[],
	to: string,
	toCols: string[],
	origin: RelationshipEdge["origin"],
): RelationshipEdge {
	return {
		type: "relationship",
		from: { node: from, columns: fromCols },
		to: { node: to, columns: toCols },
		cardinality: "many-to-one",
		origin,
	};
}

const byId = (scene: Scene): Map<string, Element> => new Map(scene.elements.map((e) => [e.id, e]));
const connectors = (scene: Scene): ConnectorElement[] =>
	scene.elements.filter((e): e is ConnectorElement => e.type === "connector");
const tables = (scene: Scene): TableElement[] => scene.elements.filter((e): e is TableElement => e.type === "table");
const shapes = (scene: Scene): ShapeElement[] => scene.elements.filter((e): e is ShapeElement => e.type === "shape");
const frames = (scene: Scene): FrameElement[] => scene.elements.filter((e): e is FrameElement => e.type === "frame");

/** Every connector end is bound to an element in the scene, at an in-range anchor that its first/last point actually touches. */
function expectConsistentBindings(scene: Scene): void {
	const ids = byId(scene);
	expect(ids.size).toBe(scene.elements.length);
	for (const c of connectors(scene)) {
		expect(c.points[0]).toEqual([0, 0]);
		const pts = absolutePoints(c);
		for (const [binding, point] of [
			[c.start, pts[0]],
			[c.end, pts[pts.length - 1]],
		] as const) {
			expect(binding).toBeDefined();
			const target = ids.get(binding!.elementId);
			expect(target).toBeDefined();
			const anchor = binding!.anchor!;
			expect(anchor[0]).toBeGreaterThanOrEqual(0);
			expect(anchor[0]).toBeLessThanOrEqual(1);
			expect(anchor[1]).toBeGreaterThanOrEqual(0);
			expect(anchor[1]).toBeLessThanOrEqual(1);
			const expected = anchorPoint(target!, anchor);
			expect(point![0]).toBeCloseTo(expected[0], 6);
			expect(point![1]).toBeCloseTo(expected[1], 6);
		}
	}
}

function overlaps(a: Element, b: Element): boolean {
	return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function expectNoOverlap(list: readonly Element[]): void {
	for (let i = 0; i < list.length; i++) {
		for (let j = i + 1; j < list.length; j++) {
			if (overlaps(list[i]!, list[j]!)) throw new Error(`${list[i]!.id} overlaps ${list[j]!.id}`);
		}
	}
}

/** Number of proper crossings between pairs of connector polylines that share no bound element. */
function crossings(scene: Scene): number {
	const lines = connectors(scene).map((c) => ({ c, pts: absolutePoints(c) }));
	let count = 0;
	for (let i = 0; i < lines.length; i++) {
		for (let j = i + 1; j < lines.length; j++) {
			const a = lines[i]!;
			const b = lines[j]!;
			const shared = [a.c.start!.elementId, a.c.end!.elementId].some(
				(id) => id === b.c.start!.elementId || id === b.c.end!.elementId,
			);
			if (shared) continue;
			for (let p = 0; p < a.pts.length - 1; p++) {
				for (let q = 0; q < b.pts.length - 1; q++) {
					if (segmentsCross(a.pts[p]!, a.pts[p + 1]!, b.pts[q]!, b.pts[q + 1]!)) count++;
				}
			}
		}
	}
	return count;
}

function segmentsCross(p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2): boolean {
	const d = (a: Vec2, b: Vec2, c: Vec2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
	const d1 = d(p3, p4, p1);
	const d2 = d(p3, p4, p2);
	const d3 = d(p1, p2, p3);
	const d4 = d(p1, p2, p4);
	return d1 * d2 < 0 && d3 * d4 < 0;
}

/** `connector id -> shape id` for every connector segment that passes through a shape it is not attached to. */
function edgesThroughNodes(scene: Scene): string[] {
	const hits: string[] = [];
	for (const c of connectors(scene)) {
		const pts = absolutePoints(c);
		for (const s of shapes(scene)) {
			if (s.id === c.start!.elementId || s.id === c.end!.elementId) continue;
			for (let i = 0; i < pts.length - 1; i++) {
				const [a, b] = [pts[i]!, pts[i + 1]!];
				const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
				const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
				if (x1 > s.x && x0 < s.x + s.w && y1 > s.y && y0 < s.y + s.h) hits.push(`${c.id} -> ${s.id}`);
			}
		}
	}
	return hits;
}

describe("table geometry stays in step with the renderer", () => {
	test("constants equal packages/canvas/render's", () => {
		expect([TABLE_HEADER_H, TABLE_ROW_H, TABLE_MIN_W]).toEqual([RENDER_HEADER_H, RENDER_ROW_H, RENDER_MIN_W]);
	});
});

describe("crowsFoot", () => {
	const cases: [RelationshipEdge["cardinality"], boolean | undefined, boolean | undefined, ArrowHead, ArrowHead][] = [
		["many-to-one", true, false, "zero-or-many", "one-only"],
		["many-to-one", true, true, "zero-or-many", "zero-or-one"],
		["many-to-one", false, false, "one-or-many", "one-only"],
		["one-to-one", true, true, "zero-or-one", "zero-or-one"],
		["one-to-one", false, false, "one-only", "one-only"],
		["one-to-many", true, false, "zero-or-one", "one-or-many"],
		["many-to-many", true, true, "zero-or-many", "zero-or-many"],
		["many-to-one", undefined, undefined, "zero-or-many", "zero-or-one"],
	];
	for (const [card, fromOpt, toOpt, start, end] of cases) {
		test(`${card} from_optional=${fromOpt} to_optional=${toOpt}`, () => {
			expect(crowsFoot({ cardinality: card, from_optional: fromOpt, to_optional: toOpt })).toEqual({ start, end });
		});
	}
});

describe("ERD view", () => {
	const spec = shop();
	const scene = specToScene(spec, { view: "erd" });

	test("is a mewdraw scene with one table per table-like node that has columns, none for exposures or ephemeral models", () => {
		expect(scene.kind).toBe("mewdraw");
		expect(scene.version).toBe(1);
		expect(
			tables(scene)
				.map((t) => t.name)
				.sort(),
		).toEqual(["audit", "customers", "order_items", "orders", "products", "supplies"]);
	});

	test("tables carry columns with types, keys and derived foreign-key flags", () => {
		const items = tables(scene).find((t) => t.name === "order_items")!;
		expect(items.columns).toEqual([
			{ name: "order_item_id", dataType: "INTEGER", key: "pk" },
			{ name: "note", dataType: "VARCHAR" },
			{ name: "order_id", dataType: "INTEGER", key: "fk" },
			{ name: "product_id", dataType: "INTEGER", key: "fk" },
		]);
		expect(items.h).toBe(TABLE_HEADER_H + 4 * TABLE_ROW_H);
		expect(items.w).toBeGreaterThanOrEqual(TABLE_MIN_W);
	});

	test("a primary key that is also a foreign key becomes pk-fk", () => {
		const doc = specToScene(
			{
				...spec,
				nodes: spec.nodes.map((n) =>
					n.id === "m.supplies" ? { ...n, columns: [col("product_id", "pk"), col("supply_id")] } : n,
				),
			},
			{ view: "erd" },
		);
		const supplies = tables(doc).find((t) => t.name === "supplies")!;
		expect(supplies.columns[0]!.key).toBe("pk-fk");
	});

	test("every relationship edge becomes one connector bound to existing tables", () => {
		expect(connectors(scene)).toHaveLength(4);
		expectConsistentBindings(scene);
		for (const c of connectors(scene)) {
			expect(byId(scene).get(c.start!.elementId)?.type).toBe("table");
			expect(byId(scene).get(c.end!.elementId)?.type).toBe("table");
		}
	});

	test("anchors point at the exact column rows the renderer draws", () => {
		const ids = byId(scene);
		for (const edge of spec.edges!.filter((e): e is RelationshipEdge => e.type === "relationship")) {
			const c = ids.get(
				`spec:rel:${edge.from.node}.${edge.from.columns.join("+")}>${edge.to.node}.${edge.to.columns.join("+")}`,
			) as ConnectorElement;
			expect(c).toBeDefined();
			const from = ids.get(c.start!.elementId) as TableElement;
			const to = ids.get(c.end!.elementId) as TableElement;
			const fromRow = from.columns.findIndex((x) => x.name === edge.from.columns[0]);
			const toRow = to.columns.findIndex((x) => x.name === edge.to.columns[0]);
			expect(fromRow).toBeGreaterThanOrEqual(0);
			expect(toRow).toBeGreaterThanOrEqual(0);
			expect(c.start!.anchor![1]).toBeCloseTo(tableRowCenter(from, fromRow) / from.h, 9);
			expect(c.end!.anchor![1]).toBeCloseTo(tableRowCenter(to, toRow) / to.h, 9);
			expect([0, 1]).toContain(c.start!.anchor![0]);
			expect([0, 1]).toContain(c.end!.anchor![0]);
		}
	});

	test("crow's-foot heads follow the cardinality; the foreign key end is the many end", () => {
		const c = connectors(scene).find((x) => x.id.startsWith("spec:rel:m.orders.customer_id"))!;
		expect([c.startHead, c.endHead]).toEqual(["zero-or-many", "zero-or-one"]);
	});

	test("inferred relationships are dashed, orange and labelled with their confidence; facts are solid", () => {
		const inferred = connectors(scene).filter((c) => c.style.strokeStyle === "dashed");
		expect(inferred.map((c) => c.id)).toEqual(["spec:rel:m.order_items.product_id>m.products.product_id"]);
		expect(inferred[0]!.label?.text).toBe("inferred 80%");
		expect(inferred[0]!.data).toEqual({
			spec: {
				origin: "inferred",
				confidence: 0.8,
				from: { node: "m.order_items", columns: ["product_id"] },
				to: { node: "m.products", columns: ["product_id"] },
			},
		});
		const facts = connectors(scene).filter((c) => c.style.strokeStyle === "solid");
		expect(facts).toHaveLength(3);
		expect(facts.every((c) => c.label === undefined)).toBe(true);
	});

	test("ambiguous candidate targets are dotted and marked with a ? and the discriminator", () => {
		const doc = shop();
		const owner = {
			...rel("m.order_items", ["note"], "m.customers", ["customer_id"], "inferred"),
			confidence: 0.5,
			reason: "note holds an owner id",
			ambiguous: true,
			discriminator: { column: "order_id", value: "customer" },
		};
		const sibling = {
			...owner,
			to: { node: "m.products", columns: ["product_id"] },
			discriminator: { column: "order_id" },
		};
		doc.edges = [...(doc.edges ?? []), owner, sibling];
		const dotted = connectors(specToScene(doc, { view: "erd" })).filter((c) => c.style.strokeStyle === "dotted");
		expect(dotted.map((c) => c.label?.text)).toEqual([
			"inferred 50% \u00b7 ? order_id=customer",
			"inferred 50% \u00b7 ? order_id",
		]);
		expect(dotted[0]!.data).toEqual({
			spec: {
				origin: "inferred",
				confidence: 0.5,
				ambiguous: true,
				discriminator: { column: "order_id", value: "customer" },
				from: owner.from,
				to: owner.to,
			},
		});
	});

	test("tables do not overlap after layout, including the unrelated table", () => {
		expectNoOverlap(tables(scene));
	});

	test("a schema without crossings in its relationship graph is drawn without crossing connectors", () => {
		expect(crossings(scene)).toBe(0);
	});

	test("isolated tables sit below the connected tables, or are omitted on request", () => {
		const audit = tables(scene).find((t) => t.name === "audit")!;
		const connected = tables(scene).filter((t) => t.name !== "audit");
		expect(audit.y).toBeGreaterThanOrEqual(Math.max(...connected.map((t) => t.y + t.h)));
		const omitted = specToScene(spec, { view: "erd", isolated: "omit" });
		expect(tables(omitted).map((t) => t.name)).not.toContain("audit");
	});

	test("composite keys bind the first column pair and label the column list", () => {
		const doc: MewdrawSpec = {
			mewdraw: "model/v1",
			title: "c",
			nodes: [
				{ id: "a", name: "a", kind: "model", columns: [col("x", "pk"), col("y", "pk")] },
				{ id: "b", name: "b", kind: "model", columns: [col("id", "pk"), col("x"), col("y")] },
			],
			edges: [rel("b", ["x", "y"], "a", ["x", "y"], "constraint")],
		};
		expect(validateSpec(doc).ok).toBe(true);
		const s = specToScene(doc, { view: "erd" });
		const c = connectors(s)[0]!;
		expect(c.label?.text).toBe("(x, y)");
		expectConsistentBindings(s);
		const b = tables(s).find((t) => t.name === "b")!;
		expect(c.start!.anchor![1]).toBeCloseTo(tableRowCenter(b, 1) / b.h, 9);
	});

	test("self references loop out of one side and stay bound", () => {
		const doc: MewdrawSpec = {
			mewdraw: "model/v1",
			title: "s",
			nodes: [{ id: "emp", name: "employees", kind: "model", columns: [col("id", "pk"), col("manager_id", "fk")] }],
			edges: [rel("emp", ["manager_id"], "emp", ["id"], "dbt_test")],
		};
		const s = specToScene(doc, { view: "erd" });
		expect(connectors(s)).toHaveLength(1);
		expectConsistentBindings(s);
	});

	test("the TB direction hint stacks referenced tables above the tables that point at them", () => {
		const s = specToScene(spec, { view: "erd", subset: "tb" });
		const [customers, orders] = [
			tables(s).find((t) => t.name === "customers")!,
			tables(s).find((t) => t.name === "orders")!,
		];
		expect(customers.y + customers.h).toBeLessThanOrEqual(orders.y);
		expectNoOverlap(tables(s));
	});

	test("spacing hint widens gaps", () => {
		const tight = specToScene(spec, { view: "erd", subset: "tb" });
		const loose = specToScene(
			{
				...spec,
				views: [
					{
						id: "tb",
						include: { nodes: ["m.customers", "m.orders"] },
						layout: { direction: "TB", spacing: "compact" },
					},
				],
			},
			{ view: "erd", subset: "tb" },
		);
		const gap = (s: Scene): number => {
			const [a, b] = [tables(s).find((t) => t.name === "customers")!, tables(s).find((t) => t.name === "orders")!];
			return b.y - (a.y + a.h);
		};
		expect(gap(tight)).toBeGreaterThan(gap(loose));
	});
});

describe("lineage view", () => {
	const spec = shop();
	const scene = specToScene(spec, { view: "lineage" });
	const ids = byId(scene);

	test("draws one shape per node, one elbow connector per lineage edge and one frame per used group", () => {
		expect(shapes(scene)).toHaveLength(spec.nodes.length);
		expect(connectors(scene)).toHaveLength(5);
		expect(frames(scene).map((f) => f.name)).toEqual(["Staging", "Marts"]);
		expect(
			connectors(scene).every((c) => c.routing === "elbow" && c.endHead === "arrow" && c.startHead === "none"),
		).toBe(true);
	});

	test("shape and colour depend on the node kind", () => {
		const kinds = (id: string): ShapeElement => ids.get(`spec:node:${id}`) as ShapeElement;
		expect(kinds("m.orders").shape).toBe("rectangle");
		expect(kinds("e.dash").shape).toBe("ellipse");
		expect(kinds("m.eph").style.strokeStyle).toBe("dashed");
		expect(kinds("m.orders").style.stroke).not.toBe(kinds("e.dash").style.stroke);
	});

	test("connectors bind shape edges (right to left) and every binding resolves", () => {
		expectConsistentBindings(scene);
		for (const c of connectors(scene)) {
			expect(c.start!.anchor).toEqual([1, 0.5]);
			expect(c.end!.anchor).toEqual([0, 0.5]);
			expect(ids.get(c.start!.elementId)?.type).toBe("shape");
		}
	});

	test("reads left to right: staging, then marts; dependencies never run backwards", () => {
		const byName = Object.fromEntries(frames(scene).map((f) => [f.name, f]));
		expect(byName.Staging!.x + byName.Staging!.w).toBeLessThan(byName.Marts!.x);
		for (const c of connectors(scene)) {
			const a = ids.get(c.start!.elementId)!;
			const b = ids.get(c.end!.elementId)!;
			expect(b.x).toBeGreaterThanOrEqual(a.x + a.w);
		}
	});

	test("long edges route around the nodes between their ends", () => {
		const doc = shop();
		doc.edges = [
			...doc.edges!,
			{ type: "lineage", from: "m.audit", to: "e.dash" },
			{ type: "lineage", from: "m.customers", to: "e.dash" },
		];
		expect(edgesThroughNodes(specToScene(doc, { view: "lineage" }))).toEqual([]);
		expect(edgesThroughNodes(scene)).toEqual([]);
	});

	test("shapes do not overlap and sit inside the frame of their group", () => {
		expectNoOverlap(shapes(scene));
		for (const s of shapes(scene)) {
			const frame = ids.get(s.frameId!)!;
			expect(s.x).toBeGreaterThanOrEqual(frame.x);
			expect(s.y).toBeGreaterThanOrEqual(frame.y);
			expect(s.x + s.w).toBeLessThanOrEqual(frame.x + frame.w);
			expect(s.y + s.h).toBeLessThanOrEqual(frame.y + frame.h);
		}
		expectNoOverlap(frames(scene));
	});

	test("chains inside one group move one sub-column right per hop", () => {
		const orders = ids.get("spec:node:m.orders")!;
		const items = ids.get("spec:node:m.order_items")!;
		const dash = ids.get("spec:node:e.dash")!;
		expect(items.x).toBeGreaterThan(orders.x);
		expect(dash.x).toBeGreaterThan(items.x);
	});

	test("labels show the display name with the version and the materialization", () => {
		const doc = shop();
		doc.nodes[1] = { ...doc.nodes[1]!, version: 2, materialization: "table" };
		const s = specToScene(doc, { view: "lineage" });
		expect((byId(s).get("spec:node:m.orders") as ShapeElement).label?.text).toBe("orders v2\ntable");
	});

	test("without declared groups nodes are columned by kind", () => {
		const doc: MewdrawSpec = {
			mewdraw: "model/v1",
			title: "k",
			nodes: [
				{ id: "s", name: "s", kind: "source" },
				{ id: "m", name: "m", kind: "model" },
				{ id: "e", name: "e", kind: "exposure" },
			],
			edges: [
				{ type: "lineage", from: "s", to: "m" },
				{ type: "lineage", from: "m", to: "e" },
			],
		};
		const s = specToScene(doc, { view: "lineage" });
		const x = (id: string): number => byId(s).get(`spec:node:${id}`)!.x;
		expect(x("s")).toBeLessThan(x("m"));
		expect(x("m")).toBeLessThan(x("e"));
		expectConsistentBindings(s);
	});

	test("a dependency that points to an earlier group still routes and stays bound", () => {
		const doc = shop();
		doc.edges = [...doc.edges!, { type: "lineage", from: "m.order_items", to: "m.audit" }];
		const s = specToScene(doc, { view: "lineage" });
		expectConsistentBindings(s);
		expectNoOverlap(shapes(s));
	});

	test("barycentre ordering removes the crossing a naive order would have", () => {
		const doc: MewdrawSpec = {
			mewdraw: "model/v1",
			title: "x",
			groups: [
				{ id: "l", label: "L", order: 0 },
				{ id: "r", label: "R", order: 1 },
			],
			// Alphabetical order puts a1,a2 above b1,b2 but the edges pair a1-b2 and a2-b1.
			nodes: ["a1", "a2"]
				.map((id) => ({ id, name: id, kind: "model" as const, group: "l" }))
				.concat(["b1", "b2"].map((id) => ({ id, name: id, kind: "model" as const, group: "r" }))),
			edges: [
				{ type: "lineage", from: "a1", to: "b2" },
				{ type: "lineage", from: "a2", to: "b1" },
			],
		};
		expect(crossings(specToScene(doc, { view: "lineage" }))).toBe(0);
	});
});

describe("subsets and options", () => {
	const spec = shop();

	test("a view restricts the diagram to its filters", () => {
		const s = specToScene(spec, { view: "lineage", subset: "marts" });
		expect(shapes(s).map((x) => x.data?.spec)).not.toContainEqual({ id: "e.dash", kind: "exposure" });
		expect(shapes(s)).toHaveLength(5);
		expect(connectors(s)).toHaveLength(3);
		expectConsistentBindings(s);
		const erd = specToScene(spec, { view: "erd", subset: "marts" });
		expect(tables(erd)).toHaveLength(5);
		expect(connectors(erd)).toHaveLength(4);
	});

	test("an unknown view is an error that lists the defined ones", () => {
		expect(() => specToScene(spec, { view: "erd", subset: "nope" })).toThrow(
			'unknown view "nope"; the spec defines: marts, tb',
		);
	});

	test("converting twice gives identical scenes and the roughness option applies", () => {
		expect(specToScene(spec, { view: "erd" })).toEqual(specToScene(spec, { view: "erd" }));
		expect(specToScene(spec, { view: "lineage" }).elements.every((e) => e.style.roughness === 0)).toBe(true);
		expect(specToScene(spec, { view: "lineage", roughness: 2 }).elements.every((e) => e.style.roughness === 2)).toBe(
			true,
		);
	});

	test("an empty spec gives an empty scene", () => {
		const empty: MewdrawSpec = { mewdraw: "model/v1", title: "e", nodes: [] };
		expect(specToScene(empty, { view: "lineage" }).elements).toEqual([]);
		expect(specToScene(empty, { view: "erd" }).elements).toEqual([]);
	});
});

describe("golden: the real jaffle-shop spec (dbt 1.12, DuckDB)", () => {
	test("extractor output: counts by kind and by edge origin", async () => {
		const spec = await loadFixture("jaffle-shop.mewdraw.yml");
		const kinds: Record<string, number> = {};
		for (const n of spec.nodes) kinds[n.kind] = (kinds[n.kind] ?? 0) + 1;
		expect(kinds).toEqual({ source: 6, seed: 6, model: 13, semantic_model: 6, metric: 23 });
		const origins: Record<string, number> = {};
		for (const e of spec.edges ?? []) {
			const key = e.type === "lineage" ? "lineage" : e.origin;
			origins[key] = (origins[key] ?? 0) + 1;
		}
		expect(origins).toEqual({ lineage: 50, dbt_test: 3, semantic: 3 });
	});

	test("lineage scene: frames, shapes and connectors line up with the spec", async () => {
		const spec = await loadFixture("jaffle-shop.mewdraw.yml");
		const scene = specToScene(spec, { view: "lineage" });
		expect(frames(scene)).toHaveLength(5);
		expect(shapes(scene)).toHaveLength(54);
		expect(connectors(scene)).toHaveLength(50);
		expectConsistentBindings(scene);
		expectNoOverlap(shapes(scene));
		expect(edgesThroughNodes(scene)).toEqual([]);
		const ids = byId(scene);
		for (const c of connectors(scene))
			expect(ids.get(c.end!.elementId)!.x).toBeGreaterThanOrEqual(ids.get(c.start!.elementId)!.x);
		const stg = ids.get("spec:node:model.jaffle_shop.stg_orders")!;
		const orders = ids.get("spec:node:model.jaffle_shop.orders")!;
		const raw = ids.get("spec:node:source.jaffle_shop.ecom.raw_orders")!;
		expect(raw.x).toBeLessThan(stg.x);
		expect(stg.x).toBeLessThan(orders.x);
	});

	test("ERD scene: every source, seed and model is a table; the six artifact relationships are solid connectors", async () => {
		const spec = await loadFixture("jaffle-shop.mewdraw.yml");
		const scene = specToScene(spec, { view: "erd" });
		expect(tables(scene)).toHaveLength(25);
		expect(connectors(scene)).toHaveLength(6);
		expect(connectors(scene).every((c) => c.style.strokeStyle === "solid")).toBe(true);
		expectConsistentBindings(scene);
		expectNoOverlap(tables(scene));
		const orders = tables(scene).find((t) => t.id === "spec:table:model.jaffle_shop.orders")!;
		expect(orders.columns.find((c) => c.name === "order_id")).toMatchObject({
			key: "pk",
			nullable: false,
			dataType: "VARCHAR",
		});
		expect(orders.columns.find((c) => c.name === "customer_id")).toMatchObject({ key: "fk" });
	});

	test("enriched spec: the inferred edges are dashed and the artifact facts are untouched", async () => {
		const base = await loadFixture("jaffle-shop.mewdraw.yml");
		const enriched = await loadFixture("jaffle-shop.enriched.mewdraw.yml");
		const facts = (s: MewdrawSpec): string =>
			JSON.stringify((s.edges ?? []).filter((e) => e.type === "lineage" || e.origin !== "inferred"));
		expect(facts(enriched)).toBe(facts(base));
		const inferred = (enriched.edges ?? []).filter(
			(e): e is RelationshipEdge => e.type === "relationship" && e.origin === "inferred",
		);
		expect(inferred).toHaveLength(4);
		for (const e of inferred) {
			const from = enriched.nodes.find((n) => n.id === e.from.node)!;
			const key = from.columns!.find((c) => c.name === e.from.columns[0])!.key;
			expect(key === "fk" || key === "pk-fk").toBe(true);
		}
		const scene = specToScene(enriched, { view: "erd" });
		expect(connectors(scene)).toHaveLength(10);
		expect(connectors(scene).filter((c) => c.style.strokeStyle === "dashed")).toHaveLength(4);
		expectConsistentBindings(scene);
		expectNoOverlap(tables(scene));
	});

	test("the tricky fixture converts in both views", async () => {
		const spec = await loadFixture("tricky.mewdraw.yml");
		for (const view of ["lineage", "erd"] as const) {
			const scene = specToScene(spec, { view });
			expectConsistentBindings(scene);
			expectNoOverlap(view === "erd" ? tables(scene) : shapes(scene));
		}
		const erd = specToScene(spec, { view: "erd" });
		expect(tables(erd).map((t) => t.name)).not.toContain("int_ephemeral");
		expect(tables(erd).map((t) => t.name)).toContain("orders v1");
		expect(tables(erd).map((t) => t.name)).toContain("orders v2");
	});
});
