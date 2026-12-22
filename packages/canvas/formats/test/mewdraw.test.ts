import { describe, expect, test } from "bun:test";
import Ajv from "ajv";
import { CORE_SCHEMA, load } from "js-yaml";
import { type ConnectorElement, type Element, type Scene, DEFAULT_STYLE, createScene } from "@opal/canvas-model";
import { MewdrawFormatError, detectFormat, fromMewdraw, importAny, parseMewdraw, toMewdraw } from "../src";
import schema from "../schema/mewdraw.schema.json";
import { connector, richScene, shape, text } from "./helpers";

type Doc = {
	mewdraw: number;
	meta: Record<string, unknown>;
	elements: Record<string, unknown>[];
	connectors: Record<string, unknown>[];
	graph: {
		entry: string[];
		exit: string[];
		order: string[];
		flow: string[][];
		cycles: { nodes: string[]; example: string[] }[];
		disconnected: string[];
		containment: { frames: Record<string, string[]> };
		nodes: Record<string, { role: string; step?: number; before?: string[]; after?: string[] }>;
	};
	layout: {
		rows: { y: number; items: string[] }[];
		columns: { x: number; items: string[] }[];
		inside: { item: string; within: string }[];
	};
	meaning: {
		sections: { frame: string; title: string }[];
		edges: { connector: string; from: string; to: string; says: string }[];
		notes: { note: string; text: string; about: string | null; rule: string; section?: string; gap?: number }[];
		comments?: { thread: string; on?: string; messages: { by: string; said: string }[] }[];
	};
};

const read = (yaml: string): Doc => load(yaml, { schema: CORE_SCHEMA }) as Doc;

/** Known coordinates, one of everything the derived sections talk about. See the comments for the picture. */
function flowScene(): Scene {
	const scene = createScene();
	const box = (id: string, label: string, x: number, y: number, over: Partial<Element> = {}): Element =>
		shape(id, "rectangle", x, y, { label: { text: label }, w: 160, h: 80, frameId: "F", ...over } as never);
	scene.elements = [
		// Section "Order flow" holds the four nodes in a loop plus the audit node.
		{
			id: "F",
			type: "frame",
			name: "Order flow",
			x: 60,
			y: 60,
			w: 800,
			h: 400,
			angle: 0,
			style: DEFAULT_STYLE,
			groupIds: [],
			locked: false,
			version: 1,
		},
		box("A", "Order API", 100, 100),
		box("B", "Queue", 400, 100, { data: { intent: "Decouples ordering from fulfilment" } }),
		box("C", "Worker", 400, 260),
		box("D", "Database", 700, 260),
		box("G", "Audit log", 100, 260),
		shape("E", "rectangle", 100, 520, { label: { text: "Spare" }, w: 160, h: 80 }),
		text("T", 400, 345, "retries 3x", { frameId: "F", w: 120, h: 25 }),
		shape("N", "note", 1000, 100, { label: { text: "Owned by payments" }, w: 160, h: 160 }),
		// A.right -> B.left, straight.
		connector(
			"c1",
			[
				[260, 140],
				[400, 140],
			],
			{
				start: { elementId: "A", anchor: [1, 0.5], gap: 0 },
				end: { elementId: "B", anchor: [0, 0.5], gap: 0 },
				label: { text: "enqueue" },
			},
		),
		// B.bottom -> C.top.
		connector(
			"c2",
			[
				[480, 180],
				[480, 260],
			],
			{
				start: { elementId: "B", anchor: [0.5, 1], gap: 0 },
				end: { elementId: "C", anchor: [0.5, 0], gap: 0 },
				label: { text: "pull" },
			},
		),
		// C.right -> D.left.
		connector(
			"c3",
			[
				[560, 300],
				[700, 300],
			],
			{ start: { elementId: "C", anchor: [1, 0.5], gap: 0 }, end: { elementId: "D", anchor: [0, 0.5], gap: 0 } },
		),
		// D.top -> B.right: closes the loop B -> C -> D -> B.
		connector(
			"c4",
			[
				[780, 260],
				[780, 140],
				[560, 140],
			],
			{
				routing: "elbow",
				start: { elementId: "D", anchor: [0.5, 0], gap: 0 },
				end: { elementId: "B", anchor: [1, 0.5], gap: 0 },
				label: { text: "ack" },
			},
		),
		// A -> G with floating ends: the sides come from where the line touches the outline.
		connector(
			"c5",
			[
				[180, 184],
				[180, 256],
			],
			{ start: { elementId: "A", gap: 4 }, end: { elementId: "G", gap: 4 } },
		),
	];
	return scene;
}

const ids = (doc: Doc): Record<string, string> =>
	Object.fromEntries([...doc.elements, ...doc.connectors].map((e) => [e.uid as string, e.id as string]));

describe("hand-built board with known coordinates", () => {
	const scene = flowScene();
	const yaml = toMewdraw(scene, {
		title: "Order flow",
		comments: [
			{ id: "k1", thread: "k1", author: "Ana", body: "Why a queue here?", anchor: { elementId: "B", dx: 10, dy: 10 } },
			{ id: "k2", thread: "k1", author: "Bo", body: "Burst traffic." },
		],
	});
	const doc = read(yaml);
	const ref = ids(doc);
	const conn = (uid: string): Record<string, unknown> => doc.connectors.find((c) => c.uid === uid)!;

	test("header names the board, its counts and where the flow starts and ends", () => {
		const head = yaml.split("\n").filter((l) => l.startsWith("#"));
		expect(head[0]).toContain('"Order flow"');
		expect(head[0]).toContain("5 connector");
		expect(head[1]).toContain(`Starts at: ${ref.A}`);
		expect(head[1]).toContain(`Ends at: ${ref.G}`);
		expect(doc.mewdraw).toBe(1);
		expect(doc.meta.units).toBe("px");
		expect(doc.meta.bounds).toEqual([60, 60, 1100, 540]);
	});

	test("records use flow style on one line", () => {
		expect(yaml).toContain("at: [100, 100]");
		expect(yaml).toContain("size: [160, 80]");
		expect(yaml).toContain("route: [[260, 140], [400, 140]]");
		expect(yaml).toMatch(/from: \{element: [a-z0-9-]+, side: right, anchor: \[1, 0.5\], gap: 0, point: \[260, 140\]\}/);
	});

	test("every connector end states side, anchor and exact attach point", () => {
		expect(conn("c1").from).toMatchObject({ element: ref.A, side: "right", anchor: [1, 0.5], point: [260, 140] });
		expect(conn("c1").to).toMatchObject({ element: ref.B, side: "left", anchor: [0, 0.5], point: [400, 140] });
		expect(conn("c2").from).toMatchObject({ side: "bottom", point: [480, 180] });
		expect(conn("c2").to).toMatchObject({ side: "top", point: [480, 260] });
		expect(conn("c4").from).toMatchObject({ element: ref.D, side: "top", point: [780, 260] });
		expect(conn("c4").to).toMatchObject({ element: ref.B, side: "right", point: [560, 140] });
		expect(conn("c4").route).toEqual([
			[780, 260],
			[780, 140],
			[560, 140],
		]);
		expect(conn("c4")).toMatchObject({
			routing: "elbow",
			start_head: "none",
			end_head: "arrow",
			direction: "forward",
			label: "ack",
		});
		// Floating ends: the side follows from where the line meets the outline.
		expect(conn("c5").from).toMatchObject({ anchor: "floating", side: "bottom", point: [180, 184] });
		expect(conn("c5").to).toMatchObject({ anchor: "floating", side: "top", point: [180, 256] });
	});

	test("before and after follow the arrows", () => {
		const n = doc.graph.nodes;
		expect(n[ref.A!]!.after).toEqual([ref.B!, ref.G!]);
		expect(n[ref.A!]!.before).toBeUndefined();
		expect(n[ref.B!]!.before).toEqual([ref.A!, ref.D!]);
		expect(n[ref.B!]!.after).toEqual([ref.C!]);
		expect(n[ref.C!]!.after).toEqual([ref.D!]);
		expect(n[ref.G!]!.before).toEqual([ref.A!]);
		expect(n[ref.G!]!.after).toBeUndefined();
		expect(n[ref.A!]).toMatchObject({ role: "entry", step: 1 });
		expect(n[ref.G!]).toMatchObject({ role: "exit", step: 2 });
		expect(n[ref.C!]!.role).toBe("cycle");
	});

	test("entry, exit, topological order and flow steps", () => {
		expect(doc.graph.entry).toEqual([ref.A!]);
		expect(doc.graph.exit).toEqual([ref.G!]);
		expect(doc.graph.order[0]).toBe(ref.A!);
		expect([...doc.graph.order].sort()).toEqual([ref.A!, ref.B!, ref.C!, ref.D!, ref.G!].sort());
		expect(doc.graph.flow[0]).toEqual([ref.A!]);
		expect([...doc.graph.flow[1]!].sort()).toEqual([ref.B!, ref.C!, ref.D!, ref.G!].sort());
	});

	test("the loop is listed as a cycle", () => {
		expect(doc.graph.cycles).toHaveLength(1);
		expect(doc.graph.cycles[0]!.nodes).toEqual([ref.B!, ref.C!, ref.D!]);
		expect(doc.graph.cycles[0]!.example).toEqual([ref.B!, ref.C!, ref.D!, ref.B!]);
	});

	test("an unconnected node is disconnected; frames contain their members", () => {
		expect(doc.graph.disconnected).toEqual([ref.E!]);
		expect(doc.graph.containment.frames[ref.F!]).toEqual([ref.A!, ref.B!, ref.C!, ref.D!, ref.G!, ref.T!]);
		expect(doc.layout.inside).toContainEqual({ item: ref.A!, within: ref.F! });
	});

	test("rows and columns list nodes aligned by their centres", () => {
		expect(doc.layout.rows).toContainEqual({ y: 140, items: [ref.A!, ref.B!] });
		expect(doc.layout.rows).toContainEqual({ y: 300, items: [ref.G!, ref.C!, ref.D!] });
		expect(doc.layout.columns).toContainEqual({ x: 480, items: [ref.B!, ref.C!] });
	});

	test("meaning: connector labels, section titles, notes and the rule that attached them", () => {
		expect(doc.meaning.sections).toEqual([{ frame: ref.F!, title: "Order flow" }]);
		expect(doc.meaning.edges).toEqual([
			{ connector: ref.c1!, from: ref.A!, to: ref.B!, says: "enqueue" },
			{ connector: ref.c2!, from: ref.B!, to: ref.C!, says: "pull" },
			{ connector: ref.c4!, from: ref.D!, to: ref.B!, says: "ack" },
		]);
		const retries = doc.meaning.notes.find((x) => x.note === ref.T!);
		expect(retries).toMatchObject({ text: "retries 3x", about: ref.C!, rule: "nearest", gap: 5, section: ref.F! });
		expect(doc.meaning.notes.find((x) => x.note === ref.N!)).toMatchObject({ about: null, rule: "none" });
		expect(doc.meaning.comments?.[0]).toMatchObject({
			thread: "k1",
			on: ref.B!,
			messages: [
				{ by: "Ana", said: "Why a queue here?" },
				{ by: "Bo", said: "Burst traffic." },
			],
		});
	});

	test("intent round-trips and is never invented", () => {
		expect(doc.elements.find((e) => e.uid === "B")!.intent).toBe("Decouples ordering from fulfilment");
		expect(doc.elements.find((e) => e.uid === "A")!.intent).toBeUndefined();
		const back = fromMewdraw(yaml);
		expect(back.elements.find((e) => e.id === "B")!.data).toEqual({ intent: "Decouples ordering from fulfilment" });
		expect(back.elements.find((e) => e.id === "A")!.data).toBeUndefined();
	});

	test("the output validates against the published JSON Schema", () => {
		const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
		expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
		const rich = read(toMewdraw(richScene()));
		expect(validate(rich), JSON.stringify(validate.errors)).toBe(true);
	});

	test("export then import gives the same scene, derived sections included or not", () => {
		for (const derived of [true, false]) {
			const back = fromMewdraw(toMewdraw(scene, { precision: "exact", derived }));
			expect(back.elements).toEqual(scene.elements);
		}
	});
});

describe("round trip", () => {
	test("the rich fixture (every element type, shapes, heads, groups, frames, icons, tables, bound connectors) comes back equal", () => {
		const scene = richScene();
		const back = fromMewdraw(toMewdraw(scene, { precision: "exact" }));
		expect(back.elements).toEqual(scene.elements);
		expect(back.assets).toEqual(scene.assets);
		expect(back.settings).toEqual(scene.settings);
	});

	test("with the default two decimals a second export is identical to the first", () => {
		const scene = richScene();
		const once = toMewdraw(scene);
		expect(toMewdraw(fromMewdraw(once))).toBe(once);
	});

	test("table connectors name the row they attach to", () => {
		const doc = read(toMewdraw(richScene()));
		const er = doc.connectors.find((c) => c.uid === "c-er")!;
		expect((er.from as Record<string, unknown>).row).toBe("customer_id");
		expect((er.to as Record<string, unknown>).row).toBe("id");
		expect(er.direction).toBe("relation");
	});

	test("presentation slides survive", () => {
		const scene = richScene();
		scene.presentation = {
			slides: [{ frameId: "fr-1", notes: "Say hi", steps: [{ ids: ["s-in-frame"], effect: "appear" }] }],
		};
		const back = fromMewdraw(toMewdraw(scene, { precision: "exact" }));
		expect(back.presentation).toEqual(scene.presentation);
	});

	test("a grid that is off keeps the size it comes back at", () => {
		const scene = createScene();
		scene.settings = { background: "#ffffff", grid: null, gridSize: 40 };
		const yaml = toMewdraw(scene);
		expect(read(yaml).meta).toMatchObject({ grid: null, grid_size: 40 });
		expect(fromMewdraw(yaml).settings).toEqual(scene.settings);
		expect(read(toMewdraw(createScene())).meta.grid_size).toBeUndefined();
	});

	test("strings a YAML reader could mistake for other types stay strings", () => {
		const labels = [
			"no",
			"yes",
			"on",
			"off",
			"null",
			"~",
			"1e3",
			"007",
			"2024-01-01",
			"0x1f",
			"true",
			"a: b",
			"# not a comment",
			"- dash",
			"",
			" padded ",
		];
		const scene = createScene();
		scene.elements = labels.map((l, i) => shape(`s${i}`, "rectangle", i * 200, 0, { label: { text: l } }));
		const yaml = toMewdraw(scene, { precision: "exact" });
		expect(fromMewdraw(yaml).elements.map((e) => (e.type === "shape" ? e.label?.text : undefined))).toEqual(labels);
	});

	test("a 1,500-node board round-trips and stays compact", () => {
		const scene = createScene();
		const els: Element[] = [];
		for (let i = 0; i < 1500; i++) {
			els.push(
				shape(`n${i}`, "rectangle", (i % 50) * 200, Math.floor(i / 50) * 120, {
					label: { text: `Node ${i}` },
					w: 160,
					h: 80,
				}),
			);
			if (i > 0)
				els.push(
					connector(
						`e${i}`,
						[
							[((i - 1) % 50) * 200 + 160, Math.floor((i - 1) / 50) * 120 + 40],
							[(i % 50) * 200, Math.floor(i / 50) * 120 + 40],
						],
						{
							start: { elementId: `n${i - 1}`, anchor: [1, 0.5], gap: 0 },
							end: { elementId: `n${i}`, anchor: [0, 0.5], gap: 0 },
						},
					),
				);
		}
		scene.elements = els;
		const t0 = performance.now();
		const yaml = toMewdraw(scene, { precision: "exact" });
		const back = fromMewdraw(yaml);
		expect(performance.now() - t0).toBeLessThan(15000);
		expect(back.elements.length).toBe(els.length);
		expect(yaml.length).toBeLessThan(3_000_000);
	});
});

describe("reading hand-written files", () => {
	test("a minimal file imports and places everything", () => {
		const scene = fromMewdraw(`mewdraw: 1
elements:
  - type: shape
    label: Web app
  - type: shape
    label: API
  - type: shape
    shape: cylinder
    label: Database
connectors:
  - from: Web app
    to: API
  - from: API
    to: Database
    label: SQL
`);
		const nodes = scene.elements.filter((e) => e.type === "shape");
		const conns = scene.elements.filter((e): e is ConnectorElement => e.type === "connector");
		expect(nodes).toHaveLength(3);
		expect(conns).toHaveLength(2);
		const byLabel = new Map(nodes.map((n) => [n.type === "shape" ? n.label?.text : "", n]));
		const [web, api, db] = [byLabel.get("Web app")!, byLabel.get("API")!, byLabel.get("Database")!];
		// Laid out left to right along the arrows, with default sizes.
		expect(web.x).toBeLessThan(api.x);
		expect(api.x).toBeLessThan(db.x);
		expect([web.w, web.h]).toEqual([160, 80]);
		expect(db.type === "shape" && db.shape).toBe("cylinder");
		// Connectors are bound, float (no anchor) and have a routed polyline between the shapes.
		expect(conns[0]!.start).toMatchObject({ elementId: web.id });
		expect(conns[0]!.start!.anchor).toBeUndefined();
		expect(conns[0]!.end).toMatchObject({ elementId: api.id });
		expect(conns[0]!.points.length).toBeGreaterThanOrEqual(2);
		expect(conns[0]!.x).toBeGreaterThanOrEqual(web.x + web.w - 1);
		expect(conns[1]!.label?.text).toBe("SQL");
		expect([conns[0]!.startHead, conns[0]!.endHead, conns[0]!.routing]).toEqual(["none", "arrow", "elbow"]);
	});

	test("a side without an anchor attaches at the middle of that side", () => {
		const scene = fromMewdraw(`mewdraw: 1
elements:
  - {id: a, type: shape, at: [0, 0], size: [100, 60], label: A}
  - {id: b, type: shape, at: [300, 0], size: [100, 60], label: B}
connectors:
  - from: {element: a, side: right}
    to: {element: b, side: left}
`);
		const c = scene.elements.find((e): e is ConnectorElement => e.type === "connector")!;
		expect(c.start!.anchor).toEqual([1, 0.5]);
		expect(c.end!.anchor).toEqual([0, 0.5]);
		expect(c.x).toBe(104);
		expect(c.y).toBe(30);
	});

	test("elements without a position go to the right of what is already placed", () => {
		const scene = fromMewdraw(`mewdraw: 1
elements:
  - {id: a, type: shape, at: [0, 0], size: [100, 60], label: A}
  - {id: b, type: shape, label: B}
`);
		const b = scene.elements.find((e) => e.id === "b")!;
		expect(b.x).toBeGreaterThanOrEqual(100 + 80);
		expect(b.y).toBe(0);
	});

	test("the derived sections are ignored, even when wrong", () => {
		const yaml = toMewdraw(flowScene(), { precision: "exact" });
		const tampered = yaml.replace(/\ngraph:\n[\s\S]*$/, "\ngraph:\n  entry: [nonsense]\nlayout: 7\nmeaning: [1, 2]\n");
		expect(fromMewdraw(tampered).elements).toEqual(flowScene().elements);
	});

	test("an unknown key on an element is kept, warned about, and written back", () => {
		const src = `mewdraw: 1
elements:
  - {id: a, type: shape, at: [0, 0], size: [100, 60], label: A, owner: payments, style: {sparkle: 3, fill: "#ffec99"}}
`;
		const parsed = parseMewdraw(src);
		expect(parsed.warnings.map((w) => w.path).sort()).toEqual(["elements[0].owner", "elements[0].style.sparkle"]);
		const out = toMewdraw(parsed.scene, { precision: "exact" });
		const doc = read(out);
		expect(doc.elements[0]!.owner).toBe("payments");
		expect((doc.elements[0]!.style as Record<string, unknown>).sparkle).toBe(3);
		expect((doc.elements[0]!.style as Record<string, unknown>).fill).toBe("#ffec99");
		expect(fromMewdraw(out).elements).toEqual(parsed.scene.elements);
	});

	test("a missing required field names its path and line", () => {
		const src = [
			"mewdraw: 1",
			"elements:",
			"  - {id: a, type: shape, label: A}",
			"  - {id: b, type: shape, label: B}",
			"connectors:",
			"  - {from: a, to: b}",
			"  - from: a",
			"    label: oops",
		].join("\n");
		const error = catchError(() => fromMewdraw(src));
		expect(error.problems).toEqual([expect.objectContaining({ path: "connectors[1].to", line: 7 })]);
		expect(error.message).toContain("connectors[1].to: missing");
		expect(error.message).toContain("line 7");
	});

	test("several problems are reported together, each with path and line", () => {
		const src = [
			"mewdraw: 1", // 1
			"elements:", // 2
			"  - {id: a, type: shape, label: A, at: [1]}", // 3
			"  - {id: b, type: blob}", // 4
			"  - {id: c, type: text}", // 5
			"  - {id: d, type: image}", // 6
			"connectors:", // 7
			"  - {from: a, to: nowhere}", // 8
			"  - {from: a, to: b, end_head: sharp}", // 9
			"  - 4", // 10
		].join("\n");
		const error = catchError(() => fromMewdraw(src));
		const summary = error.problems.map((p) => `${p.path}@${p.line}`);
		expect(summary).toEqual([
			"elements[0].at@3",
			"elements[1].type@4",
			"elements[2].text@5",
			"elements[3].asset@6",
			"connectors[0].to.element@8",
			"connectors[1].end_head@9",
			"connectors[2]@10",
		]);
		expect(error.message).toContain("7 problems");
		expect(error.problems[0]!.message).toContain("pair of numbers");
		expect(error.problems[4]!.message).toContain('no element with id or label "nowhere"');
	});

	test("rejects a missing or unknown version, and reports YAML syntax errors with a line", () => {
		expect(catchError(() => fromMewdraw("elements: []")).problems[0]).toMatchObject({ path: "mewdraw" });
		expect(catchError(() => fromMewdraw("mewdraw: 2\nelements: []")).message).toContain("unsupported version");
		const syntax = catchError(() => fromMewdraw("mewdraw: 1\nelements: [\n  - a: ]]\n"));
		expect(syntax.problems[0]!.message).toContain("YAML syntax error");
		expect(syntax.problems[0]!.line).toBeGreaterThan(1);
	});

	test("a label that matches two elements is ambiguous", () => {
		const error = catchError(() =>
			fromMewdraw(
				"mewdraw: 1\nelements:\n  - {type: shape, label: X}\n  - {type: shape, label: X}\nconnectors:\n  - {from: X, to: X}\n",
			),
		);
		expect(error.message).toContain("matches 2 elements by label");
	});
});

describe("file detection", () => {
	test("a .mewdraw file is recognised, with or without a comment block; model/v1 specs are not", async () => {
		const yaml = toMewdraw(richScene());
		expect(detectFormat(yaml)).toBe("mewdraw");
		expect(detectFormat("mewdraw: 1\n")).toBe("mewdraw");
		expect(detectFormat("mewdraw: model/v1\ntitle: x\nnodes: []\n")).toBe("unknown");
		const scene = await importAny(yaml);
		expect(scene.elements).toHaveLength(richScene().elements.length);
	});
});

function catchError(fn: () => unknown): MewdrawFormatError {
	try {
		fn();
	} catch (e) {
		expect(e).toBeInstanceOf(MewdrawFormatError);
		return e as MewdrawFormatError;
	}
	throw new Error("expected the call to throw");
}
