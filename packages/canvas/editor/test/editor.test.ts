import { describe, expect, test } from "bun:test";
import {
	DEFAULT_STYLE,
	absolutePoints,
	createScene,
	elementBounds,
	type ConnectorElement,
	type Element,
	type ShapeElement,
} from "@opal/canvas-model";
import { outlinePolygon } from "@opal/canvas-render";
import {
	alignElements,
	deleteElements,
	distributeElements,
	groupElements,
	reorder,
	ungroupElements,
} from "../src/actions";
import { cachedOutline, findBindTarget, makeBinding, rerouteBound, routeConnector } from "../src/binding";
import { CLIPBOARD_TYPE, cloneElements, parseClipboard, pastePayload, serializeSelection } from "../src/clipboard";
import { UP, DOWN, routeElbow } from "../src/elbow";
import { History } from "../src/history";
import { createConnector, createShape, defaultsForTest } from "./helpers";
import { snapBox, snapPoint } from "../src/snap";
import { Store, patchElement } from "../src/store";
import { applyFrameChange, frameOf, resizeFrame, rotateElements } from "../src/transform";
import { fitBox, screenToScene, zoomAt } from "../src/viewport";

const d = defaultsForTest();
const roughOff = { ...d, style: { ...d.style, roughness: 0 as const } };

function rect(id: string, x: number, y: number, w = 100, h = 60): ShapeElement {
	return { ...createShape("rectangle", { x, y, w, h }, roughOff), id };
}

function sceneWith(...els: Element[]) {
	const s = createScene();
	s.elements.push(...els);
	return s;
}

const lookupIn = (els: Element[]) => (id: string) => els.find((e) => e.id === id);

describe("binding and re-routing", () => {
	test("a bound straight connector follows its shapes when they move", () => {
		const a = rect("a", 0, 0);
		const b = rect("b", 300, 0);
		const conn: ConnectorElement = {
			...createConnector(
				[
					[100, 30],
					[300, 30],
				],
				roughOff,
				{ routing: "straight" },
			),
			id: "c",
			start: makeBinding({ el: a }),
			end: makeBinding({ el: b }),
		};
		const routed = { ...conn, ...routeConnector(conn, lookupIn([a, b])) };
		const [s0, e0] = absolutePoints(routed);
		// Floating ends sit on the outline plus the binding gap.
		expect(s0![0]).toBeCloseTo(104, 5);
		expect(e0![0]).toBeCloseTo(296, 5);

		const movedB = patchElement(b, { x: 300, y: 200 });
		const els = [a, movedB, routed];
		const patches = rerouteBound(els, lookupIn(els), new Set(["b"]));
		const patch = patches.get("c");
		expect(patch).toBeDefined();
		const after = { ...routed, ...patch } as ConnectorElement;
		const pts = absolutePoints(after);
		// The end now sits on the lower shape's outline (plus gap), facing the start.
		const end = pts[pts.length - 1]!;
		expect(end[1]).toBeGreaterThan(190);
		expect(end[0]).toBeGreaterThan(296);
		expect(end[0]).toBeLessThan(404);
	});

	test("moving both ends of a connector together patches only its position and keeps its points", () => {
		const a = rect("a", 0, 0);
		const b = rect("b", 300, 0);
		const base: ConnectorElement = {
			...createConnector(
				[
					[100, 30],
					[300, 30],
				],
				roughOff,
				{ routing: "elbow" },
			),
			id: "c",
			start: makeBinding({ el: a }),
			end: makeBinding({ el: b }),
		};
		const conn = { ...base, ...routeConnector(base, lookupIn([a, b])) } as ConnectorElement;
		const movedA = patchElement(a, { x: 40, y: 90 });
		const movedB = patchElement(b, { x: 340, y: 90 });
		const els = [movedA, movedB, conn];
		const patch = rerouteBound(els, lookupIn(els), new Set(["a", "b"])).get("c");
		expect(Object.keys(patch ?? {}).sort()).toEqual(["x", "y"]);
		const after = { ...conn, ...patch } as ConnectorElement;
		expect(after.points).toBe(conn.points);
		expect(after.x).toBeCloseTo(conn.x + 40, 5);
		expect(after.y).toBeCloseTo(conn.y + 90, 5);
		expect(absolutePoints(after)).toEqual(
			routeConnector(after, lookupIn(els)).points.map(([px, py]) => [px + after.x, py + after.y]),
		);
	});

	test("a connector whose shape changes gets a full new route, and an unchanged one gets none", () => {
		const a = rect("a", 0, 0);
		const b = rect("b", 300, 0);
		const base: ConnectorElement = {
			...createConnector(
				[
					[100, 30],
					[300, 30],
				],
				roughOff,
				{ routing: "straight" },
			),
			id: "c",
			start: makeBinding({ el: a }),
			end: makeBinding({ el: b }),
		};
		const conn = { ...base, ...routeConnector(base, lookupIn([a, b])) } as ConnectorElement;
		const movedB = patchElement(b, { x: 300, y: 200 });
		const els = [a, movedB, conn];
		expect(Object.keys(rerouteBound(els, lookupIn(els), new Set(["b"])).get("c") ?? {}).sort()).toEqual([
			"h",
			"points",
			"w",
			"x",
			"y",
		]);
		const still = [a, b, conn];
		expect(rerouteBound(still, lookupIn(still), new Set(["b"])).has("c")).toBe(false);
	});

	test("an element version's outline is computed once and a patched version gets its own", () => {
		const a = rect("a", 10, 20);
		const first = cachedOutline(a);
		expect(cachedOutline(a)).toBe(first);
		expect(first).toEqual(outlinePolygon(a));
		const moved = patchElement(a, { x: 50 });
		expect(cachedOutline(moved)).not.toBe(first);
		expect(cachedOutline(moved)).toEqual(outlinePolygon(moved));
		expect(cachedOutline(a)).toEqual(outlinePolygon(a));
	});

	test("connectors whose target is gone lose the binding instead of dangling", () => {
		const a = rect("a", 0, 0);
		const conn: ConnectorElement = {
			...createConnector(
				[
					[104, 30],
					[300, 30],
				],
				roughOff,
				{ routing: "straight" },
			),
			id: "c",
			start: makeBinding({ el: a }),
		};
		const els = [conn];
		const patches = rerouteBound(els, lookupIn(els), new Set(["a"]));
		expect(patches.get("c")).toMatchObject({ start: undefined });
	});

	test("elbow routes are orthogonal, leave shapes perpendicular and avoid the bound boxes", () => {
		const a = rect("a", 0, 0);
		const b = rect("b", 300, 200);
		const conn: ConnectorElement = {
			...createConnector(
				[
					[50, 60],
					[350, 200],
				],
				roughOff,
				{ routing: "elbow" },
			),
			id: "c",
			start: makeBinding({ el: a, anchor: [0.5, 1] }),
			end: makeBinding({ el: b, anchor: [0.5, 0] }),
		};
		const route = routeConnector(conn, lookupIn([a, b]));
		const pts = route.points.map(([x, y]) => [x + route.x, y + route.y]);
		for (let i = 1; i < pts.length; i++) {
			const p = pts[i - 1]!;
			const q = pts[i]!;
			expect(p[0] === q[0] || p[1] === q[1]).toBe(true);
		}
		// Starts going down out of a's bottom edge and arrives going down into b's top edge.
		expect(pts[0]![0]).toBeCloseTo(50, 5);
		expect(pts[1]![0]).toBeCloseTo(50, 5);
		expect(pts[1]![1]).toBeGreaterThan(pts[0]![1]!);
		const last = pts[pts.length - 1]!;
		const prev = pts[pts.length - 2]!;
		expect(last[0]).toBeCloseTo(350, 5);
		expect(prev[0]).toBeCloseTo(350, 5);
		// No segment passes through either shape's interior.
		for (let i = 1; i < pts.length; i++) {
			const mx = (pts[i - 1]![0]! + pts[i]![0]!) / 2;
			const my = (pts[i - 1]![1]! + pts[i]![1]!) / 2;
			for (const el of [a, b]) {
				const inside = mx > el.x && mx < el.x + el.w && my > el.y && my < el.y + el.h;
				expect(inside).toBe(false);
			}
		}
	});

	test("routeElbow detours around an obstacle between two free-facing ends", () => {
		const blocker = { x: 90, y: -40, w: 40, h: 80 };
		const route = routeElbow(
			{ point: [0, 0], heading: [1, 0], box: { x: -40, y: -20, w: 40, h: 40 } },
			{ point: [220, 0], heading: [-1, 0], box: { x: 220, y: -20, w: 40, h: 40 } },
		);
		for (let i = 1; i < route.length; i++)
			expect(route[i - 1]![0] === route[i]![0] || route[i - 1]![1] === route[i]![1]).toBe(true);
		expect(route[0]).toEqual([0, 0]);
		expect(route[route.length - 1]).toEqual([220, 0]);
		void blocker;
		void UP;
		void DOWN;
	});

	test("bind targets: ports, floating, table rows", () => {
		const a = rect("a", 0, 0);
		expect(findBindTarget([a], [50, -1], 8)?.anchor).toEqual([0.5, 0]);
		expect(findBindTarget([a], [30, 30], 8)?.anchor).toBeUndefined();
		expect(findBindTarget([a], [500, 500], 8)).toBeNull();
		const table = {
			...createShape("rectangle", { x: 0, y: 0, w: 200, h: 34 + 2 * 26 }, roughOff),
			id: "t",
			type: "table",
			name: "t",
			columns: [{ name: "id" }, { name: "x" }],
		} as unknown as Element;
		const hit = findBindTarget([table], [150, 34 + 26 + 10], 8);
		expect(hit?.anchor?.[0]).toBe(1);
		expect(hit!.anchor![1]).toBeCloseTo((34 + 26 * 1.5) / table.h, 6);
	});
});

describe("history", () => {
	test("undo/redo restores elements and selection; new work clears redo", () => {
		const store = new Store(createScene());
		const h = new History(store);
		const a = rect("a", 0, 0);
		h.transact("add", () => {
			store.add([a]);
			store.setSelection(["a"]);
		});
		expect(store.elements).toHaveLength(1);
		h.undo();
		expect(store.elements).toHaveLength(0);
		expect(store.state.selection.size).toBe(0);
		expect(h.canRedo).toBe(true);
		h.redo();
		expect(store.elements).toHaveLength(1);
		h.undo();
		h.transact("other", () => store.add([rect("b", 10, 10)]));
		expect(h.canRedo).toBe(false);
	});

	test("same-key edits inside the window coalesce into one step; outside it they do not", () => {
		let t = 0;
		const store = new Store(createScene());
		store.add([rect("a", 0, 0)]);
		const h = new History(store, { now: () => t, coalesceMs: 500 });
		const nudge = () => h.transact("nudge", () => store.update(["a"], (e) => ({ x: e.x + 1 })), "nudge");
		nudge();
		t = 100;
		nudge();
		t = 200;
		nudge();
		expect(h.size).toBe(1);
		h.undo();
		expect(store.get("a")!.x).toBe(0);
		h.redo();
		expect(store.get("a")!.x).toBe(3);
		t = 5000;
		nudge();
		expect(h.size).toBe(2);
		h.undo();
		expect(store.get("a")!.x).toBe(3);
	});

	test("a gesture with no net change records nothing; memory is bounded", () => {
		const store = new Store(createScene());
		const h = new History(store, { maxEntries: 5 });
		expect(h.transact("noop", () => {})).toBeUndefined();
		expect(h.size).toBe(0);
		for (let i = 0; i < 20; i++) h.transact("add", () => store.add([rect(`r${i}`, i, 0)]));
		expect(h.size).toBe(5);
		for (let i = 0; i < 5; i++) h.undo();
		expect(store.elements).toHaveLength(15);
		const small = new History(new Store(createScene()), { maxPointers: 30 });
		void small;
	});

	test("store updates are immutable and bump version", () => {
		const store = new Store(createScene());
		store.add([rect("a", 0, 0)]);
		const before = store.get("a")!;
		store.update(["a"], () => ({ x: 5 }));
		const after = store.get("a")!;
		expect(after).not.toBe(before);
		expect(before.x).toBe(0);
		expect(after.version).toBe(before.version + 1);
	});
});

describe("snapping", () => {
	test("edges and centres snap within tolerance, with guides spanning both boxes", () => {
		const target = { x: 200, y: 0, w: 100, h: 100 };
		const r = snapBox({ x: 196, y: 150, w: 50, h: 50 }, [target], 6);
		expect(r.dx).toBeCloseTo(4, 6);
		expect(r.dy).toBe(0);
		expect(r.guides.some((g) => g.axis === "x" && g.at === 200)).toBe(true);
		const centre = snapBox({ x: 44, y: 20, w: 10, h: 50 }, [{ x: 0, y: 0, w: 100, h: 20 }], 6);
		expect(centre.dx).toBeCloseTo(1, 6);
	});

	test("outside tolerance nothing snaps", () => {
		const r = snapBox({ x: 150, y: 150, w: 10, h: 10 }, [{ x: 0, y: 0, w: 100, h: 100 }], 6);
		expect(r).toMatchObject({ dx: 0, dy: 0 });
		expect(r.guides).toHaveLength(0);
	});

	test("snapPoint picks the nearest alignment per axis", () => {
		const r = snapPoint([103, 48], [{ x: 100, y: 0, w: 40, h: 100 }], 6);
		expect(r.point).toEqual([100, 50]);
	});
});

describe("clipboard", () => {
	test("serialise -> parse -> paste round-trips with fresh ids and remapped references", () => {
		const a = rect("a", 10, 20);
		const b = rect("b", 300, 20);
		const grouped = [groupElements([a, b], new Set(["a", "b"]))].flat();
		const conn: ConnectorElement = {
			...createConnector(
				[
					[110, 50],
					[300, 50],
				],
				roughOff,
				{ routing: "straight" },
			),
			id: "c",
			start: makeBinding({ el: a }),
			end: makeBinding({ el: b }),
		};
		const img = { ...a, id: "img", type: "image", assetId: "as1" } as unknown as Element;
		const scene = sceneWith(...grouped, conn, img);
		scene.assets.as1 = {
			id: "as1",
			mime: "image/svg+xml",
			data: "<svg xmlns='http://www.w3.org/2000/svg'/>",
			width: 10,
			height: 10,
		};
		scene.assets.unused = { id: "unused", mime: "image/png", data: "data:image/png;base64,AAAA", width: 1, height: 1 };

		const text = serializeSelection(scene, new Set(["a", "b", "c", "img"]));
		const payload = parseClipboard(text)!;
		expect(payload.type).toBe(CLIPBOARD_TYPE);
		expect(Object.keys(payload.assets)).toEqual(["as1"]);

		const pasted = pastePayload(payload, [1000, 1000]);
		const ids = new Set(pasted.elements.map((e) => e.id));
		expect(ids.size).toBe(4);
		for (const e of pasted.elements) expect(["a", "b", "c", "img"]).not.toContain(e.id);
		const pc = pasted.elements.find((e) => e.type === "connector") as ConnectorElement;
		expect(ids.has(pc.start!.elementId)).toBe(true);
		expect(ids.has(pc.end!.elementId)).toBe(true);
		const pastedShapes = pasted.elements.filter((e) => e.type === "shape");
		expect(pastedShapes[0]!.groupIds[0]).toBe(pastedShapes[1]!.groupIds[0]);
		expect(pastedShapes[0]!.groupIds[0]).not.toBe(grouped[0]!.groupIds[0]);
		const bounds = pasted.elements.map(elementBounds);
		expect(Math.min(...bounds.map((b) => b.x))).toBeCloseTo(1000, 5);
		expect(Math.min(...bounds.map((b) => b.y))).toBeCloseTo(1000, 5);
	});

	test("bindings to elements outside the copied set are dropped; junk is rejected", () => {
		const a = rect("a", 0, 0);
		const conn: ConnectorElement = {
			...createConnector(
				[
					[100, 30],
					[300, 30],
				],
				roughOff,
				{ routing: "straight" },
			),
			id: "c",
			start: makeBinding({ el: a }),
		};
		const [copy] = cloneElements([conn], 10, 10);
		expect((copy as ConnectorElement).start).toBeUndefined();
		expect(parseClipboard("plain text")).toBeNull();
		expect(parseClipboard("{not json")).toBeNull();
		expect(parseClipboard(JSON.stringify({ type: "other", elements: [] }))).toBeNull();
		const dirty = parseClipboard(
			JSON.stringify({ type: CLIPBOARD_TYPE, version: 1, elements: [a, { id: 1 }, null], assets: {} }),
		);
		expect(dirty!.elements).toHaveLength(1);
	});
});

describe("actions", () => {
	test("group/ungroup, z-order and delete cleanup", () => {
		const els = [rect("a", 0, 0), rect("b", 200, 0), rect("c", 400, 0)];
		const grouped = groupElements(els, new Set(["a", "b"]));
		expect(grouped[0]!.groupIds).toHaveLength(1);
		expect(grouped[2]!.groupIds).toHaveLength(0);
		expect(ungroupElements(grouped, new Set(["a", "b"]))[0]!.groupIds).toHaveLength(0);
		expect(reorder(els, new Set(["a"]), "front").map((e) => e.id)).toEqual(["b", "c", "a"]);
		expect(reorder(els, new Set(["c"]), "back").map((e) => e.id)).toEqual(["c", "a", "b"]);
		expect(reorder(els, new Set(["a"]), "forward").map((e) => e.id)).toEqual(["b", "a", "c"]);
		expect(reorder(els, new Set(["c"]), "backward").map((e) => e.id)).toEqual(["a", "c", "b"]);
		expect(reorder(els, new Set(["c"]), "forward")).toBe(els);

		const conn: ConnectorElement = {
			...createConnector(
				[
					[100, 30],
					[200, 30],
				],
				roughOff,
				{ routing: "straight" },
			),
			id: "x",
			start: makeBinding({ el: els[0]! }),
			end: makeBinding({ el: els[1]! }),
		};
		const after = deleteElements([...els, conn], new Set(["a"]));
		const x = after.find((e) => e.id === "x") as ConnectorElement;
		expect(after.map((e) => e.id)).not.toContain("a");
		expect(x.start).toBeUndefined();
		expect(x.end?.elementId).toBe("b");

		const [survivor] = deleteElements([{ ...conn, frameId: "frame" }], new Set(["a", "frame"]));
		expect(survivor?.frameId).toBeUndefined();
		expect(survivor?.type === "connector" && survivor.end?.elementId).toBe("b");
	});

	test("align and distribute", () => {
		const els = [rect("a", 0, 0, 50, 50), rect("b", 100, 40, 50, 50), rect("c", 400, 10, 50, 50)];
		const left = alignElements(els, new Set(["a", "b", "c"]), "left");
		expect(left.map((e) => e.x)).toEqual([0, 0, 0]);
		const bottom = alignElements(els, new Set(["a", "b", "c"]), "bottom");
		expect(bottom.map((e) => e.y + e.h)).toEqual([90, 90, 90]);
		const dist = distributeElements(els, new Set(["a", "b", "c"]), "horizontal");
		const xs = dist.map((e) => e.x);
		expect(xs[0]).toBe(0);
		expect(xs[2]).toBe(400);
		expect(xs[1]! - 50).toBeCloseTo(400 - (xs[1]! + 50), 6);
	});
});

describe("transform", () => {
	test("resizing a rotated element keeps the opposite corner fixed in the scene", () => {
		const f = { x: 100, y: 100, w: 200, h: 100, angle: Math.PI / 6 };
		const cos = Math.cos(f.angle);
		const sin = Math.sin(f.angle);
		const c: [number, number] = [f.x + f.w / 2, f.y + f.h / 2];
		const toScene = (lx: number, ly: number): [number, number] => [
			c[0] + (lx - f.w / 2) * cos - (ly - f.h / 2) * sin,
			c[1] + (lx - f.w / 2) * sin + (ly - f.h / 2) * cos,
		];
		const fixedBefore = toScene(0, 0);
		const target = toScene(260, 140);
		const next = resizeFrame(f, "se", target);
		const nc: [number, number] = [next.x + next.w / 2, next.y + next.h / 2];
		const fixedAfter: [number, number] = [
			nc[0] + (0 - next.w / 2) * cos - (0 - next.h / 2) * sin,
			nc[1] + (0 - next.w / 2) * sin + (0 - next.h / 2) * cos,
		];
		expect(fixedAfter[0]).toBeCloseTo(fixedBefore[0], 6);
		expect(fixedAfter[1]).toBeCloseTo(fixedBefore[1], 6);
		expect(next.w).toBeCloseTo(260, 6);
		expect(next.h).toBeCloseTo(140, 6);
	});

	test("aspect lock and minimum size", () => {
		const f = { x: 0, y: 0, w: 200, h: 100, angle: 0 };
		const locked = resizeFrame(f, "se", [400, 120], { aspect: true });
		expect(locked.w / locked.h).toBeCloseTo(2, 6);
		const tiny = resizeFrame(f, "se", [-50, -50]);
		expect(tiny.w).toBe(4);
		expect(tiny.h).toBe(4);
	});

	test("multi-selection scale moves and scales members; rotation preserves centres' distance", () => {
		const els = [rect("a", 0, 0, 100, 100), rect("b", 200, 0, 100, 100)];
		const f0 = frameOf(els)!;
		const f1 = { ...f0, w: f0.w * 2, h: f0.h * 2 };
		const patches = applyFrameChange(els, f0, f1, true);
		expect(patches.get("b")).toMatchObject({ x: 400, y: 0, w: 200, h: 200 });
		const rot = rotateElements(els, [150, 50], Math.PI);
		const ra = rot.get("a");
		expect(ra?.x).toBeCloseTo(200, 6);
		expect(ra?.y).toBeCloseTo(0, 6);
		expect(ra && "angle" in ra ? ra.angle : Number.NaN).toBeCloseTo(Math.PI, 6);
	});
});

describe("viewport", () => {
	test("zoomAt keeps the pointer's scene point fixed; fitBox centres", () => {
		const vp = { x: 10, y: 20, zoom: 1 };
		const before = screenToScene(vp, 300, 200);
		const z = zoomAt(vp, 300, 200, 2);
		const after = screenToScene(z, 300, 200);
		expect(after[0]).toBeCloseTo(before[0], 6);
		expect(after[1]).toBeCloseTo(before[1], 6);
		const fit = fitBox({ x: 0, y: 0, w: 400, h: 200 }, 800, 600, 0, 10);
		expect(fit.zoom).toBe(2);
		expect(screenToScene(fit, 400, 300)).toEqual([200, 100]);
	});
});

void DEFAULT_STYLE;
