import { describe, expect, test } from "bun:test";
import {
	type Asset,
	type ConnectorElement,
	type Element,
	type FrameElement,
	type ShapeElement,
	type TableElement,
	elementBounds,
} from "@opal/canvas-model";
import { toMermaid } from "../src";
import { fromMermaid } from "../src/mermaid/import";
import { parseMermaid } from "../src/mermaid/parse";
import { connector, richScene, shape, table } from "./helpers";

const shapes = (els: Element[]) => els.filter((e): e is ShapeElement => e.type === "shape");
const connectors = (els: Element[]) => els.filter((e): e is ConnectorElement => e.type === "connector");
const labelOf = (els: Element[], text: string) => shapes(els).find((s) => s.label?.text === text)!;

function overlap(a: Element, b: Element): boolean {
	const p = elementBounds(a);
	const q = elementBounds(b);
	return p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
}

describe("flowchart parser", () => {
	test("reads directions, shapes, labels and chained links", () => {
		const g = parseMermaid(`flowchart LR
  A[Start] --> B(Rounded) --> C([Stadium]) --> D{Choice}
  D -->|yes| E((Circle))
  D -- no --> F[(Database)]
  G{{Hex}} --- H[/Slant/]
  I>Flag] -.-> J
  K ==> L
  M --x N
  O --o P
  Q <--> R`);
		if (g.kind !== "flowchart") throw new Error("expected flowchart");
		expect(g.direction).toBe("LR");
		const node = (id: string) => g.nodes.find((n) => n.id === id)!;
		expect(node("A")).toMatchObject({ text: "Start", shape: "rectangle", radius: 0 });
		expect(node("B")).toMatchObject({ shape: "rectangle", radius: 12 });
		expect(node("C")).toMatchObject({ shape: "rectangle", radius: "pill" });
		expect(node("D").shape).toBe("diamond");
		expect(node("E").shape).toBe("ellipse");
		expect(node("F").shape).toBe("cylinder");
		expect(node("G").shape).toBe("hexagon");
		expect(node("H").shape).toBe("parallelogram");
		expect(node("I").shape).toBe("note");
		const edge = (from: string, to: string) => g.edges.find((e) => e.from === from && e.to === to)!;
		expect(edge("D", "E").label).toBe("yes");
		expect(edge("D", "F").label).toBe("no");
		expect(edge("G", "H")).toMatchObject({ startHead: "none", endHead: "none", line: "solid" });
		expect(edge("I", "J")).toMatchObject({ line: "dotted", endHead: "arrow" });
		expect(edge("K", "L").line).toBe("thick");
		expect(edge("M", "N").endHead).toBe("bar");
		expect(edge("O", "P").endHead).toBe("circle-outline");
		expect(edge("Q", "R")).toMatchObject({ startHead: "arrow", endHead: "arrow" });
		expect(g.edges).toHaveLength(11);
	});

	test("graph TD is top-to-bottom; & fans out; semicolons separate statements", () => {
		const g = parseMermaid("graph TD\n  A & B --> C & D; E --> F");
		if (g.kind !== "flowchart") throw new Error("expected flowchart");
		expect(g.direction).toBe("TB");
		expect(g.edges.map((e) => `${e.from}>${e.to}`)).toEqual(["A>C", "A>D", "B>C", "B>D", "E>F"]);
	});

	test("quoted labels keep special characters; entity codes and <br/> are decoded", () => {
		const g = parseMermaid('flowchart TB\n  A["a (b) [c] {d} --> e"] --> B["x#quot;y#35;<br/>z"]');
		if (g.kind !== "flowchart") throw new Error("expected flowchart");
		expect(g.nodes[0]!.text).toBe("a (b) [c] {d} --> e");
		expect(g.nodes[1]!.text).toBe('x"y#\nz');
	});

	test("node shape syntax id@{ shape: ..., label: ... }", () => {
		const g = parseMermaid('flowchart TB\n  A@{ shape: cyl, label: "Store" } --> B@{ shape: diamond }');
		if (g.kind !== "flowchart") throw new Error("expected flowchart");
		expect(g.nodes[0]).toMatchObject({ shape: "cylinder", text: "Store" });
		expect(g.nodes[1]!.shape).toBe("diamond");
	});

	test("subgraphs nest and own their nodes; style, classDef and class apply", () => {
		const g = parseMermaid(`flowchart TB
  subgraph outer [Outer title]
    A
    subgraph inner
      B
    end
  end
  C
  A --> B --> C
  style A fill:#f9f,stroke:#333,stroke-width:4px
  classDef hot fill:#f00,color:#fff
  class C hot
  B:::hot`);
		if (g.kind !== "flowchart") throw new Error("expected flowchart");
		expect(g.subgraphs).toEqual([
			{ id: "outer", title: "Outer title" },
			{ id: "inner", title: "inner", parent: "outer" },
		]);
		const node = (id: string) => g.nodes.find((n) => n.id === id)!;
		expect(node("A").subgraph).toBe("outer");
		expect(node("B").subgraph).toBe("inner");
		expect(node("C").subgraph).toBeUndefined();
		expect(node("A").style).toEqual({ fill: "#f9f", stroke: "#333", strokeWidth: 4 });
		expect(node("C").style).toEqual({ fill: "#f00", color: "#fff" });
		expect(node("B").style).toEqual({ fill: "#f00", color: "#fff" });
	});

	test("comments, front matter and a trailing %% are ignored", () => {
		const g = parseMermaid("---\ntitle: T\n---\n%% hello\nflowchart LR\n  A --> B %% trailing\n");
		if (g.kind !== "flowchart") throw new Error("expected flowchart");
		expect(g.edges).toHaveLength(1);
	});

	test("unsupported diagram types and empty input fail with a clear message", () => {
		expect(() => parseMermaid("sequenceDiagram\n A->>B: hi")).toThrow(
			/Unsupported Mermaid diagram type "sequenceDiagram"/,
		);
		expect(() => parseMermaid("  \n")).toThrow(/Empty/);
	});
});

describe("ER parser", () => {
	test("entities, attributes, keys, comments and every cardinality marker", () => {
		const g = parseMermaid(`erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER ||--|{ LINE-ITEM : contains
  PRODUCT |o..o| SUPPLIER : "sourced from"
  A }o--|| B : x
  A }|..o| C : y
  CUSTOMER {
    string name PK
    int id PK, FK "surrogate"
    string email UK
  }
  p[Person]`);
		if (g.kind !== "er") throw new Error("expected er");
		const rel = (from: string, to: string) => g.relations.find((r) => r.from === from && r.to === to)!;
		expect(rel("CUSTOMER", "ORDER")).toMatchObject({
			fromHead: "one-only",
			toHead: "zero-or-many",
			identifying: true,
			label: "places",
		});
		expect(rel("ORDER", "LINE-ITEM")).toMatchObject({ toHead: "one-or-many" });
		expect(rel("PRODUCT", "SUPPLIER")).toMatchObject({
			fromHead: "zero-or-one",
			toHead: "zero-or-one",
			identifying: false,
			label: "sourced from",
		});
		expect(g.relations.find((r) => r.from === "A" && r.to === "B")).toMatchObject({
			fromHead: "zero-or-many",
			toHead: "one-only",
		});
		expect(g.relations.find((r) => r.from === "A" && r.to === "C")).toMatchObject({
			fromHead: "one-or-many",
			toHead: "zero-or-one",
			identifying: false,
		});
		const customer = g.entities.find((e) => e.name === "CUSTOMER")!;
		expect(customer.columns).toEqual([
			{ name: "name", dataType: "string", key: "pk" },
			{ name: "id", dataType: "int", key: "pk-fk", note: "surrogate" },
			{ name: "email", dataType: "string" },
		]);
		expect(g.entities.find((e) => e.name === "p")?.alias).toBe("Person");
	});
});

describe("fromMermaid layout", () => {
	test("flowchart: nodes do not overlap, connectors bind to them and flow follows the direction", async () => {
		const scene = await fromMermaid(`flowchart LR
  A[Start] --> B{Ok?}
  B -->|yes| C((Done))
  B -->|no| D[Retry]
  D --> B`);
		const nodes = shapes(scene.elements);
		expect(nodes).toHaveLength(4);
		for (let i = 0; i < nodes.length; i++)
			for (let j = i + 1; j < nodes.length; j++) expect(overlap(nodes[i]!, nodes[j]!), `${i}/${j}`).toBe(false);
		const a = labelOf(scene.elements, "Start");
		const b = labelOf(scene.elements, "Ok?");
		const c = labelOf(scene.elements, "Done");
		expect(a.x).toBeLessThan(b.x);
		expect(b.x).toBeLessThan(c.x);
		expect(b.shape).toBe("diamond");
		expect(c.shape).toBe("ellipse");
		const links = connectors(scene.elements);
		expect(links).toHaveLength(4);
		const ids = new Set(nodes.map((n) => n.id));
		for (const l of links) {
			expect(ids.has(l.start!.elementId)).toBe(true);
			expect(ids.has(l.end!.elementId)).toBe(true);
			expect(l.endHead).toBe("arrow");
			expect(l.points.length).toBeGreaterThanOrEqual(2);
		}
		expect(
			links
				.map((l) => l.label?.text)
				.filter(Boolean)
				.sort(),
		).toEqual(["no", "yes"]);
		// The connector end touches the target outline, not its centre.
		const ab = links.find((l) => l.start!.elementId === a.id)!;
		const last = ab.points.at(-1)!;
		expect(Math.abs(ab.x + last[0] - b.x)).toBeLessThan(b.w);
	});

	test("direction TB lays out top to bottom and BT reverses it", async () => {
		const down = await fromMermaid("flowchart TB\n A --> B");
		const up = await fromMermaid("flowchart BT\n A --> B");
		expect(labelOf(down.elements, "A").y).toBeLessThan(labelOf(down.elements, "B").y);
		expect(labelOf(up.elements, "A").y).toBeGreaterThan(labelOf(up.elements, "B").y);
	});

	test("subgraphs become frames that contain their members, nested frames nest", async () => {
		const scene = await fromMermaid(`flowchart TB
  subgraph outer [Outer]
    A --> B
    subgraph inner [Inner]
      C
    end
  end
  B --> C
  D --> A`);
		const frames = scene.elements.filter((e): e is FrameElement => e.type === "frame");
		expect(frames.map((f) => f.name)).toEqual(["Outer", "Inner"]);
		const [outer, inner] = frames as [FrameElement, FrameElement];
		expect(inner.frameId).toBe(outer.id);
		const contains = (f: Element, el: Element) => {
			const p = elementBounds(f);
			const q = elementBounds(el);
			return q.x >= p.x && q.y >= p.y && q.x + q.w <= p.x + p.w && q.y + q.h <= p.y + p.h;
		};
		for (const text of ["A", "B"]) {
			const n = labelOf(scene.elements, text);
			expect(n.frameId).toBe(outer.id);
			expect(contains(outer, n)).toBe(true);
		}
		const c = labelOf(scene.elements, "C");
		expect(c.frameId).toBe(inner.id);
		expect(contains(inner, c)).toBe(true);
		expect(contains(outer, inner)).toBe(true);
		expect(labelOf(scene.elements, "D").frameId).toBeUndefined();
		// Frames precede their members.
		expect(scene.elements.indexOf(outer)).toBeLessThan(scene.elements.indexOf(inner));
		expect(scene.elements.indexOf(inner)).toBeLessThan(scene.elements.indexOf(c));
	});

	test("styles reach the elements", async () => {
		const scene = await fromMermaid(
			"flowchart TB\n A[Hot] --> B\n style A fill:#ff0000,stroke:#00f,stroke-width:5px,color:#fff\n B ==> C\n C -.-> D",
		);
		const a = labelOf(scene.elements, "Hot");
		expect(a.style).toMatchObject({
			fill: "#ff0000",
			fillStyle: "solid",
			stroke: "#0000ff",
			strokeWidth: 5,
			textColor: "#ffffff",
		});
		const links = connectors(scene.elements);
		expect(links.find((l) => l.style.strokeWidth === 4)).toBeDefined();
		expect(links.find((l) => l.style.strokeStyle === "dashed")).toBeDefined();
	});

	test("ER diagram: tables sized to their rows, relations bound with crow's feet", async () => {
		const scene = await fromMermaid(`erDiagram
  CUSTOMER ||--o{ ORDER : places
  CUSTOMER {
    uuid id PK
    string name
  }
  ORDER {
    uuid id PK
    uuid customer_id FK
    numeric total
  }`);
		const tables = scene.elements.filter((e): e is TableElement => e.type === "table");
		expect(tables.map((t) => t.name).sort()).toEqual(["CUSTOMER", "ORDER"]);
		const order = tables.find((t) => t.name === "ORDER")!;
		expect(order.h).toBe(34 + 3 * 26);
		expect(order.columns[1]).toEqual({ name: "customer_id", dataType: "uuid", key: "fk" });
		expect(overlap(tables[0]!, tables[1]!)).toBe(false);
		const rel = connectors(scene.elements)[0]!;
		expect(rel).toMatchObject({ startHead: "one-only", endHead: "zero-or-many" });
		expect(rel.label?.text).toBe("places");
		expect(tables.map((t) => t.id)).toContain(rel.start!.elementId);
		expect(tables.map((t) => t.id)).toContain(rel.end!.elementId);
	});

	test("a diagram with no nodes is an error", async () => {
		await expect(fromMermaid("flowchart TD\n")).rejects.toThrow("no nodes");
	});
});

describe("toMermaid", () => {
	test("flowchart: shapes, labels, links, heads and styles", () => {
		const scene = richScene();
		scene.elements = [
			shape("a", "rectangle", 0, 0, { label: { text: "Start" } }),
			shape("b", "diamond", 300, 0, {
				label: { text: 'Ok? "yes"' },
				style: { ...shape("x", "rectangle", 0, 0).style, fill: "#ffec99", fillStyle: "solid" },
			}),
			shape("c", "ellipse", 600, 0, { label: { text: "Done\nnow" } }),
			shape("d", "rectangle", 300, 200, {
				label: { text: "Pill" },
				style: { ...shape("x", "rectangle", 0, 0).style, radius: 45 },
				h: 90,
			}),
			connector(
				"l1",
				[
					[140, 45],
					[300, 45],
				],
				{ start: { elementId: "a", gap: 0 }, end: { elementId: "b", gap: 0 } },
			),
			connector(
				"l2",
				[
					[440, 45],
					[600, 45],
				],
				{
					start: { elementId: "b", gap: 0 },
					end: { elementId: "c", gap: 0 },
					label: { text: "yes" },
					startHead: "arrow",
				},
			),
			connector(
				"l3",
				[
					[370, 90],
					[370, 200],
				],
				{
					start: { elementId: "b", gap: 0 },
					end: { elementId: "d", gap: 0 },
					endHead: "none",
					style: { ...shape("x", "rectangle", 0, 0).style, strokeStyle: "dashed" },
				},
			),
			connector("dangling", [
				[0, 300],
				[100, 300],
			]),
		];
		const text = toMermaid(scene);
		expect(text).toBe(
			[
				"flowchart LR",
				'  n1["Start"]',
				'  n2{"Ok? #quot;yes#quot;"}',
				'  n3(("Done<br/>now"))',
				'  n4(["Pill"])',
				"  n1 --> n2",
				'  n2 <-->|"yes"| n3',
				"  n2 -.- n4",
				"  style n2 fill:#ffec99",
				"",
			].join("\n"),
		);
	});

	test("frames become subgraphs", () => {
		const scene = richScene();
		scene.elements = [
			{ ...shape("f", "rectangle", 0, 0), type: "frame", name: "Zone" } as unknown as FrameElement,
			shape("a", "rectangle", 10, 10, { frameId: "f", label: { text: "In" } }),
			shape("b", "rectangle", 400, 10, { label: { text: "Out" } }),
			connector(
				"l",
				[
					[150, 55],
					[400, 55],
				],
				{ start: { elementId: "a", gap: 0 }, end: { elementId: "b", gap: 0 } },
			),
		];
		const text = toMermaid(scene);
		expect(text).toContain('subgraph s1["Zone"]\n    n1["In"]\n  end');
		expect(text).toContain('  n2["Out"]');
	});

	test("tables become an erDiagram with crow's-foot tokens", () => {
		const scene = richScene();
		scene.elements = [
			table("t1", 0, 0, {
				name: "customers",
				schema: undefined,
				columns: [{ name: "id", dataType: "uuid", key: "pk" }],
			}),
			table("t2", 400, 0, { name: "order items", schema: "shop" }),
			connector(
				"l",
				[
					[220, 40],
					[400, 40],
				],
				{
					start: { elementId: "t1", gap: 0 },
					end: { elementId: "t2", gap: 0 },
					startHead: "one-only",
					endHead: "zero-or-many",
					label: { text: "has" },
				},
			),
			connector(
				"m",
				[
					[220, 80],
					[400, 80],
				],
				{
					start: { elementId: "t2", gap: 0 },
					end: { elementId: "t1", gap: 0 },
					startHead: "one-or-many",
					endHead: "zero-or-one",
					style: { ...shape("x", "rectangle", 0, 0).style, strokeStyle: "dashed" },
				},
			),
		];
		const text = toMermaid(scene);
		expect(text.startsWith("erDiagram\n")).toBe(true);
		expect(text).toContain("  customers {\n    uuid id PK\n  }");
		expect(text).toContain('  order_items["shop.order items"] {');
		expect(text).toContain('    uuid customer_id FK "customers.id"');
		expect(text).toContain('  customers ||--o{ order_items : "has"');
		expect(text).toContain('  order_items }|..o| customers : ""');
	});

	test("exported text is accepted by the parser and keeps the structure", async () => {
		const scene = richScene();
		const text = toMermaid(scene);
		const again = parseMermaid(text);
		if (again.kind !== "flowchart") throw new Error("expected flowchart");
		expect(again.nodes.length).toBe(
			shapes(scene.elements).length + scene.elements.filter((e) => e.type === "table").length,
		);
		const reimported = await fromMermaid(text);
		expect(shapes(reimported.elements).length).toBe(again.nodes.length);
	});

	test("ER export re-imports", async () => {
		const scene = richScene();
		scene.elements = [
			table("t1", 0, 0, { name: "a", schema: undefined }),
			table("t2", 400, 0, { name: "b", schema: undefined }),
			connector(
				"l",
				[
					[220, 40],
					[400, 40],
				],
				{
					start: { elementId: "t1", gap: 0 },
					end: { elementId: "t2", gap: 0 },
					startHead: "one-only",
					endHead: "one-or-many",
					label: { text: "r" },
				},
			),
		];
		const back = await fromMermaid(toMermaid(scene));
		const tables = back.elements.filter((e): e is TableElement => e.type === "table");
		expect(tables.map((t) => t.columns.map((c) => c.name))).toEqual([
			["id", "customer_id", "total"],
			["id", "customer_id", "total"],
		]);
		expect(connectors(back.elements)[0]).toMatchObject({ startHead: "one-only", endHead: "one-or-many" });
		expect(connectors(back.elements)[0]!.label?.text).toBe("r");
	});

	test("a scene without shapes or tables cannot be exported", () => {
		const scene = richScene();
		scene.elements = [];
		expect(() => toMermaid(scene)).toThrow("Nothing to export");
	});

	test("the input scene is not modified", () => {
		const scene = richScene();
		const before = structuredClone(scene);
		toMermaid(scene);
		expect(scene).toEqual(before);
	});
});

describe("icons on flowchart nodes", () => {
	const asset = (key: string): Asset => ({
		id: `asset-${key}`,
		mime: "image/svg+xml",
		data: "<svg/>",
		width: 48,
		height: 24,
		source: { iconKey: key, packId: "p", license: "MIT" },
	});
	const PIPELINE = `flowchart LR
  %% icon S: snowpipe
  S[Snowpipe] --> R[Raw layer] --> T{Valid?}
  T -->|yes| B[Tableau]
  %% icon B: tableau
  subgraph Serve
    B
  end`;

	test("a resolved box becomes a captioned image with a bound connector that ends on the picture", async () => {
		const asked: { id: string; label: string; hint: string | undefined }[] = [];
		const scene = await fromMermaid(PIPELINE, {
			icon: async (r) => {
				asked.push({ id: r.id, label: r.label, hint: r.hint });
				return r.id === "S" ? asset("p:snowpipe") : r.id === "B" ? asset("p:tableau") : undefined;
			},
		});
		// Decisions are never looked up; hints are keyed by node id and found anywhere in the text.
		expect(asked.map((a) => a.id).sort()).toEqual(["B", "R", "S"]);
		expect(asked.find((a) => a.id === "S")).toEqual({ id: "S", label: "Snowpipe", hint: "snowpipe" });
		expect(asked.find((a) => a.id === "R")?.hint).toBeUndefined();

		const images = scene.elements.filter((e) => e.type === "image");
		expect(images.map((i) => i.label?.text).sort()).toEqual(["Snowpipe", "Tableau"]);
		// 48x24 is a wordmark shape: as wide as icons go (88) rather than 56 across.
		expect(images.every((i) => i.label?.position === "below" && i.w === 88 && i.h === 44)).toBe(true);
		expect(Object.keys(scene.assets).sort()).toEqual(["asset-p:snowpipe", "asset-p:tableau"]);
		expect(labelOf(scene.elements, "Raw layer").type).toBe("shape");

		const snow = images.find((i) => i.label?.text === "Snowpipe")!;
		const raw = labelOf(scene.elements, "Raw layer");
		const link = connectors(scene.elements).find((c) => c.start?.elementId === snow.id)!;
		expect(link.end?.elementId).toBe(raw.id);
		// The line starts on the right edge of the picture (left-to-right layout), not on the wider layout box.
		expect(link.x).toBeCloseTo(snow.x + snow.w, 0);
		// The frame still encloses its icon member.
		const frame = scene.elements.find((e): e is FrameElement => e.type === "frame")!;
		const tableau = images.find((i) => i.label?.text === "Tableau")!;
		expect(tableau.frameId).toBe(frame.id);
		expect(tableau.x).toBeGreaterThanOrEqual(frame.x);
		expect(tableau.x + tableau.w).toBeLessThanOrEqual(frame.x + frame.w);
	});

	test("exporting a diagram with icons keeps the icon boxes and their icon hints, so a follow-up change can redraw them", async () => {
		const scene = await fromMermaid(PIPELINE, {
			icon: async (r) =>
				r.id === "S" ? asset("snowflake:snowpipe") : r.id === "B" ? asset("simple-icons:tableau") : undefined,
		});
		const text = toMermaid(scene);
		expect(text).toContain("flowchart LR");
		expect(text).toContain('["Snowpipe"]');
		expect(text).toContain('["Tableau"]');
		expect(text).toMatch(/%% icon n\d+: snowpipe/);
		expect(text).toMatch(/%% icon n\d+: tableau/);
		const again = await fromMermaid(text, {
			icon: async (r) =>
				r.hint === "snowpipe"
					? asset("snowflake:snowpipe")
					: r.hint === "tableau"
						? asset("simple-icons:tableau")
						: undefined,
		});
		expect(
			again.elements
				.filter((e) => e.type === "image")
				.map((i) => i.label?.text)
				.sort(),
		).toEqual(["Snowpipe", "Tableau"]);
		expect(connectors(again.elements)).toHaveLength(connectors(scene.elements).length);
	});

	test("equal icons share one asset; a failing or empty lookup leaves plain shapes", async () => {
		const same = await fromMermaid("flowchart TD\n A[One] --> B[Two]", { icon: async () => asset("p:same") });
		expect(Object.keys(same.assets)).toEqual(["asset-p:same"]);
		expect(same.elements.filter((e) => e.type === "image")).toHaveLength(2);
		const shared = await fromMermaid("flowchart TD\n A[One] --> B[Two]", {
			icon: async (r) => ({ ...asset("p:same"), id: `copy-${r.id}` }),
		});
		expect(Object.keys(shared.assets)).toHaveLength(1);

		const failing = await fromMermaid("flowchart TD\n A[One] --> B[Two]", {
			icon: async () => {
				throw new Error("boom");
			},
		});
		expect(shapes(failing.elements)).toHaveLength(2);
		expect(Object.keys(failing.assets)).toHaveLength(0);
	});

	test("without the option nothing changes, and ER diagrams ignore it", async () => {
		const plain = await fromMermaid("flowchart TD\n A[One] --> B[Two]");
		expect(plain.elements.some((e) => e.type === "image")).toBe(false);
		const er = await fromMermaid("erDiagram\n A ||--o{ B : has", {
			icon: async () => {
				throw new Error("must not be called");
			},
		});
		expect(er.elements.some((e) => e.type === "table")).toBe(true);
	});

	test("a two-line caption stays inside its lane frame", async () => {
		const scene = await fromMermaid(
			'flowchart LR\n subgraph Lane\n  A["Dead-letter queue<br/>(Amazon SQS)"] --> B[Next]\n end',
			{ icon: async () => asset("p:x") },
		);
		const frame = scene.elements.find((e): e is FrameElement => e.type === "frame")!;
		const a = scene.elements.find((e) => e.type === "image" && e.label?.text.startsWith("Dead-letter"))!;
		// Two caption lines below the picture (20 px each plus the 6 px gap) must end above the frame's bottom edge.
		expect(a.y + a.h + 6 + 2 * 20).toBeLessThanOrEqual(frame.y + frame.h);
	});

	test("icon boxes keep their neighbours apart", async () => {
		const scene = await fromMermaid("flowchart LR\n A[Alpha] --> B[Beta] --> C[Gamma]\n A --> C", {
			icon: async () => asset("p:x"),
		});
		const els = scene.elements.filter((e) => e.type === "image");
		for (let i = 0; i < els.length; i++)
			for (let j = i + 1; j < els.length; j++) expect(overlap(els[i]!, els[j]!)).toBe(false);
	});
});
