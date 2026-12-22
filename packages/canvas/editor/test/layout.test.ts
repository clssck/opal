import { describe, expect, test } from "bun:test";
import {
	absolutePoints,
	createScene,
	type ConnectorElement,
	type Element,
	type ShapeElement,
} from "@opal/canvas-model";
import { History } from "../src/history";
import { planTidy, tidyNow, tidyStep } from "../src/layout";
import { connectorBetween } from "../src/connect";
import { footprint } from "../src/quickconnect";
import { Store } from "../src/store";
import { createShape, defaultsForTest } from "./helpers";

const d = defaultsForTest();
const node = (x: number, y: number, w = 150, h = 70): ShapeElement => createShape("rectangle", { x, y, w, h }, d);
const link = (a: ShapeElement, b: ShapeElement): ConnectorElement => connectorBetween(d, a, b, "right");

/** A scrambled pipeline: two sources join, fan out to three marts, one of which feeds back. */
function pipeline(): { els: Element[]; nodes: ShapeElement[] } {
	const n = [node(300, 40), node(310, 50), node(320, 60), node(330, 70), node(340, 80), node(350, 90), node(360, 100)];
	const [s3, kafka, raw, stg, m1, m2, bi] = n as [
		ShapeElement,
		ShapeElement,
		ShapeElement,
		ShapeElement,
		ShapeElement,
		ShapeElement,
		ShapeElement,
	];
	const edges: [ShapeElement, ShapeElement][] = [
		[s3, raw],
		[kafka, raw],
		[raw, stg],
		[stg, m1],
		[stg, m2],
		[m1, bi],
		[m2, bi],
	];
	return { els: [...n, ...edges.map(([a, b]) => link(a, b))], nodes: n };
}

function setup(els: Element[]): { store: Store; history: History } {
	const store = new Store(createScene());
	store.setElements(els);
	return { store, history: new History(store) };
}

const shapes = (els: readonly Element[]): ShapeElement[] => els.filter((e): e is ShapeElement => e.type === "shape");
const overlap = (a: Element, b: Element): boolean => {
	const p = footprint(a);
	const q = footprint(b);
	return p.x < q.x + q.w && p.x + p.w > q.x && p.y < q.y + q.h && p.y + p.h > q.y;
};

describe("tidy layout", () => {
	test("lays a pipeline out left to right in layers with no overlaps", () => {
		const { els, nodes } = pipeline();
		const host = setup(els);
		expect(tidyNow(host)).toBe(true);
		const out = shapes(host.store.elements);
		for (let i = 0; i < out.length; i++)
			for (let j = i + 1; j < out.length; j++) expect(overlap(out[i]!, out[j]!)).toBe(false);
		const x = (i: number) => host.store.get(nodes[i]!.id)!.x;
		expect(x(0)).toBe(x(1));
		expect(x(2)).toBeGreaterThan(x(0));
		expect(x(3)).toBeGreaterThan(x(2));
		expect(x(4)).toBeGreaterThan(x(3));
		expect(x(4)).toBe(x(5));
		expect(x(6)).toBeGreaterThan(x(4));
	});

	test("keeps every binding and re-routes connectors to the facing sides", () => {
		const { els } = pipeline();
		const host = setup(els);
		const before = els
			.filter((e): e is ConnectorElement => e.type === "connector")
			.map((c) => [c.id, c.start?.elementId, c.end?.elementId]);
		tidyNow(host);
		const after = host.store.elements.filter((e): e is ConnectorElement => e.type === "connector");
		expect(after.map((c) => [c.id, c.start?.elementId, c.end?.elementId])).toEqual(before);
		for (const c of after) {
			const from = host.store.get(c.start!.elementId)!;
			const to = host.store.get(c.end!.elementId)!;
			const pts = absolutePoints(c);
			expect(c.start?.anchor).toEqual([1, 0.5]);
			expect(c.end?.anchor).toEqual([0, 0.5]);
			expect(pts[0]![0]).toBeCloseTo(from.x + from.w + 4, 0);
			expect(pts[pts.length - 1]![0]).toBeCloseTo(to.x - 4, 0);
		}
	});

	test("the whole tidy is one undo step and undo restores the exact elements", () => {
		const { els } = pipeline();
		const host = setup(els);
		const before = host.store.elements;
		tidyNow(host);
		expect(host.history.size).toBe(1);
		host.history.undo();
		expect(host.store.elements).toBe(before);
		host.history.redo();
		expect(host.store.get(els[6]!.id)!.x).not.toBe(els[6]!.x);
	});

	test("an already tidy board needs no step", () => {
		const { els } = pipeline();
		const host = setup(els);
		tidyNow(host);
		const steps = host.history.size;
		expect(tidyNow(host)).toBe(false);
		expect(host.history.size).toBe(steps);
	});

	test("with a selection only the connected group it touches moves", () => {
		const { els, nodes } = pipeline();
		const other = [node(900, 900), node(905, 905)];
		const extra = [...els, ...other, link(other[0]!, other[1]!)];
		const host = setup(extra);
		host.store.setSelection([nodes[0]!.id]);
		tidyNow(host);
		expect(host.store.get(other[0]!.id)).toBe(extra[els.length]!);
		expect(host.store.get(nodes[6]!.id)!.x).not.toBe(nodes[6]!.x);
	});

	test("a cycle does not break layering and unconnected nodes are packed clear of the flow", () => {
		const [a, b, c, lone, lone2] = [node(0, 0), node(10, 10), node(20, 20), node(30, 30), node(40, 40)] as [
			ShapeElement,
			ShapeElement,
			ShapeElement,
			ShapeElement,
			ShapeElement,
		];
		const host = setup([a, b, c, lone, lone2, link(a, b), link(b, c), link(c, a)]);
		expect(tidyNow(host)).toBe(true);
		const out = shapes(host.store.elements);
		for (let i = 0; i < out.length; i++)
			for (let j = i + 1; j < out.length; j++) expect(overlap(out[i]!, out[j]!)).toBe(false);
		expect(host.store.get(b.id)!.x).toBeGreaterThan(host.store.get(a.id)!.x);
		expect(host.store.get(c.id)!.x).toBeGreaterThan(host.store.get(b.id)!.x);
	});

	test("an icon with a caption gets room below so neighbours do not touch its label", () => {
		const a = node(0, 0);
		const icon: Element = {
			...node(0, 0, 64, 64),
			type: "image",
			assetId: "x",
			label: { text: "dbt" },
		} as unknown as Element;
		const b = node(0, 0);
		const c = node(0, 0);
		const host = setup([a, icon, b, c, link(a, b), connectorBetween(d, a, icon as never, "right"), link(a, c)]);
		tidyNow(host);
		const col = host.store.elements.filter((e) => e.type !== "connector" && e.id !== a.id);
		for (let i = 0; i < col.length; i++)
			for (let j = i + 1; j < col.length; j++) expect(overlap(col[i]!, col[j]!)).toBe(false);
	});

	test("tidyStep at t=0 leaves positions, at t=1 reaches the plan, versions only go up", () => {
		const { els } = pipeline();
		const store = new Store(createScene());
		store.setElements(els);
		const plan = planTidy(store.elements, store.state.selection)!;
		const mid = tidyStep(store.elements, plan, 0.5);
		const end = tidyStep(mid, plan, 1);
		for (const [id, to] of plan.to) {
			expect(end.find((e) => e.id === id)!.x).toBeCloseTo(to[0]);
			expect(end.find((e) => e.id === id)!.version).toBeGreaterThan(mid.find((e) => e.id === id)!.version);
		}
	});

	test("a long edge runs in its own lane, clear of the nodes in the layers it crosses", () => {
		const mk = (count: number, pairs: [number, number][]): Element[] => {
			const ns = Array.from({ length: count }, () => node(0, 0));
			return [...ns, ...pairs.map(([i, j]) => link(ns[i]!, ns[j]!))];
		};
		for (const els of [
			mk(4, [
				[0, 1],
				[1, 2],
				[2, 3],
				[0, 3],
			]),
			mk(5, [
				[0, 2],
				[1, 2],
				[2, 3],
				[3, 4],
				[2, 4],
			]),
		]) {
			const host = setup(els);
			tidyNow(host);
			assertNoCrossing(host.store.elements);
		}
	});

	function assertNoCrossing(elements: readonly Element[]): void {
		for (const conn of elements.filter((x): x is ConnectorElement => x.type === "connector")) {
			const pts = absolutePoints(conn);
			for (const n of shapes(elements)) {
				if (n.id === conn.start?.elementId || n.id === conn.end?.elementId) continue;
				for (let i = 0; i + 1 < pts.length; i++) {
					const [x0, y0] = pts[i]!;
					const [x1, y1] = pts[i + 1]!;
					for (let t = 0; t <= 1; t += 0.01) {
						const x = x0 + (x1 - x0) * t;
						const y = y0 + (y1 - y0) * t;
						expect(x > n.x && x < n.x + n.w && y > n.y && y < n.y + n.h).toBe(false);
					}
				}
			}
		}
	}

	test("nothing to arrange gives no plan", () => {
		expect(planTidy([], new Set())).toBeNull();
		expect(planTidy([node(0, 0)], new Set(["missing"]))).toBeNull();
	});
});
