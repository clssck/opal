import { beforeAll, describe, expect, test } from "bun:test";
import {
	absolutePoints,
	createScene,
	elementBounds,
	type ConnectorElement,
	type Element,
	type Id,
	type ShapeElement,
} from "@opal/canvas-model";
import { Rng } from "../../recognize/test/synth";
import { DEG, ellipse, rectangle, segment, wobblyCircle } from "../../recognize/test/strokes";
import type { Point } from "@opal/canvas-recognize";
import { History } from "../src/history";
import { createFreedraw, createShape } from "../src/ops";
import { Sketch, type SketchCandidate, type SketchHost } from "../src/sketch";
import type { EditorEvents } from "../src/editor";
import { snapMoveIn, type SnapContext } from "../src/snap";
import { Store } from "../src/store";
import { defaultsForTest } from "./helpers";

beforeAll(async () => {
	// Sketch debounces with `window.setTimeout`; bun has no `window`.
	Object.assign(globalThis, { window: globalThis });
	// The recogniser loads on demand; `flush` reads synchronously once it is in.
	await new Sketch(new Host()).warm();
});

/** A host over a real store and history, snapping through the same pure functions `Editor.snapMove` uses. */
class Host implements SketchHost {
	readonly store = new Store(createScene());
	readonly history = new History(this.store);
	readonly events: { name: keyof EditorEvents; payload: SketchCandidate }[] = [];

	constructor(grid: number | null = null, zoom = 1) {
		this.store.setSettings({ grid });
		this.store.setViewport({ x: 0, y: 0, zoom });
	}

	get zoom(): number {
		return this.store.state.viewport.zoom;
	}

	tol(px: number): number {
		return px / this.zoom;
	}

	transact<T>(label: string, fn: () => T): T {
		return this.history.transact(label, fn);
	}

	select(ids: Iterable<Id>): void {
		this.store.setSelection(ids);
	}

	emit<K extends "sketch-candidate" | "sketch-unrecognized">(name: K, payload: EditorEvents[K]): void {
		this.events.push({ name, payload });
	}

	snapMove(box: Parameters<SketchHost["snapMove"]>[0], exclude: ReadonlySet<Id>, off: boolean) {
		const ctx: SnapContext = {
			elements: this.store.elements,
			view: { x: -10000, y: -10000, w: 20000, h: 20000 },
			grid: this.store.scene.settings.grid,
			tol: this.tol(6),
		};
		return snapMoveIn(ctx, box, exclude, off);
	}

	/** Put a shape on the board (not through history, like a scene that was already there). */
	addShape(id: Id, kind: "rectangle" | "ellipse", x: number, y: number, w: number, h: number): ShapeElement {
		const d = defaultsForTest();
		const el: ShapeElement = { ...createShape(kind, { x, y, w, h }, d), id };
		this.store.add([el]);
		return el;
	}

	/** Draw strokes as the pencil tool would (one undo step each) and return their ids. */
	draw(...strokes: Point[][]): Id[] {
		return strokes.map((pts) => {
			const el = createFreedraw(pts, [], defaultsForTest());
			this.history.transact("Draw", () => this.store.add([el]));
			return el.id;
		});
	}

	/** Pen-up on every stroke with `keys`, then the pause: recognise now. */
	sketch(sk: Sketch, ids: Id[], keys: { shift?: boolean; mod?: boolean } = {}): void {
		for (const id of ids) sk.add(id, keys);
		sk.flush();
	}

	get shapes(): Element[] {
		return this.store.elements.filter((e) => e.type !== "freedraw");
	}

	only(): Element {
		expect(this.shapes).toHaveLength(1);
		return this.shapes[0]!;
	}
}

const box = (el: Element) => ({ x: el.x, y: el.y, w: el.w, h: el.h });

describe("smart sketch beautifies", () => {
	test("a wobbly near-circle becomes a circle with equal sides and no tilt", () => {
		const host = new Host();
		const ids = host.draw(ellipse(new Rng(1), { cx: 410, cy: 305, a: 52, b: 47, amp: 2 }));
		host.sketch(new Sketch(host), ids);
		const el = host.only();
		expect(el).toMatchObject({ type: "shape", shape: "ellipse", angle: 0 });
		expect(el.w).toBe(el.h);
		expect(el.x + el.w / 2).toBeCloseTo(410, 0);
		expect(el.y + el.h / 2).toBeCloseTo(305, 0);
	});

	test("the owner's wobbly circle (radius 90, 5 lobes, 8% squashed) is cleaned up locally, with no AI candidate", () => {
		const host = new Host();
		const ids = host.draw(wobblyCircle(400, 300, 90));
		const sk = new Sketch(host);
		host.sketch(sk, ids);
		expect(host.events).toHaveLength(0);
		const el = host.only();
		expect(el).toMatchObject({ shape: "ellipse", angle: 0 });
		expect(el.w).toBe(el.h);
	});

	test("a rectangle tilted 7 degrees comes out level; one tilted 25 degrees keeps its tilt", () => {
		const host = new Host();
		host.sketch(new Sketch(host), host.draw(rectangle(new Rng(2), 300, 250, 220, 120, 7 * DEG)));
		expect(host.only().angle).toBe(0);

		const tilted = new Host();
		tilted.sketch(new Sketch(tilted), tilted.draw(rectangle(new Rng(3), 300, 250, 220, 120, 25 * DEG)));
		expect(tilted.only().angle / DEG).toBeGreaterThan(20);
		expect(tilted.only().angle / DEG).toBeLessThan(30);
	});

	test("Shift forces a circle from an oval; without it the oval stays", () => {
		const oval = () => ellipse(new Rng(4), { cx: 300, cy: 300, a: 130, b: 75 });
		const plain = new Host();
		plain.sketch(new Sketch(plain), plain.draw(oval()));
		expect(plain.only().w / plain.only().h).toBeGreaterThan(1.5);

		const forced = new Host();
		forced.sketch(new Sketch(forced), forced.draw(oval()), { shift: true });
		expect(forced.only().w).toBe(forced.only().h);
	});

	test("the keys of any stroke in the drawing count, and are forgotten after it", () => {
		const host = new Host();
		const sk = new Sketch(host);
		const a = host.draw(
			[
				[100, 100],
				[300, 102],
			],
			[
				[100, 140],
				[300, 141],
			],
		);
		sk.add(a[0]!);
		sk.add(a[1]!, { shift: true });
		sk.reset();
		// A reset drawing leaves no memory of Shift for the next one.
		const oval = host.draw(ellipse(new Rng(5), { cx: 300, cy: 400, a: 130, b: 75 }));
		host.sketch(sk, oval);
		expect(host.only().w / host.only().h).toBeGreaterThan(1.5);
	});
});

describe("smart sketch places shapes on the grid", () => {
	test("grid on: a near-circle lands on whole grid steps in size and position", () => {
		const host = new Host(20);
		host.sketch(new Sketch(host), host.draw(ellipse(new Rng(1), { cx: 410, cy: 305, a: 52, b: 47, amp: 2 })));
		expect(box(host.only())).toEqual({ x: 360, y: 260, w: 100, h: 100 });
	});

	test("grid on: a slightly tilted rectangle is levelled, sized in steps and placed on the grid", () => {
		const host = new Host(20);
		host.sketch(new Sketch(host), host.draw(rectangle(new Rng(2), 303, 247, 217, 123, 7 * DEG)));
		const el = host.only();
		expect(el.angle).toBe(0);
		expect(box(el)).toEqual({ x: 200, y: 180, w: 220, h: 120 });
	});

	test("a side only snaps to whole steps when that changes it by less than 25%", () => {
		const host = new Host(40);
		// 130 x 70: 130 -> 120 (8%) snaps, 70 -> 80 (14%) snaps; 150 x 60: 60 -> 80 (33%) stays.
		host.sketch(new Sketch(host), host.draw(rectangle(new Rng(6), 400, 400, 150, 60)));
		const el = host.only();
		expect(el.w).toBe(160);
		expect(el.h).toBeGreaterThan(55);
		expect(el.h).toBeLessThan(65);
		expect(el.x % 40).toBe(0);
		expect(el.y % 40).toBe(0);
	});

	test("grid on beats alignment with a nearby shape", () => {
		const host = new Host(20);
		host.addShape("b", "rectangle", 303, 103, 200, 100);
		host.sketch(new Sketch(host), host.draw(rectangle(new Rng(7), 400, 300, 200, 100)));
		const el = host.shapes.find((e) => e.id !== "b")!;
		expect(el.x % 20).toBe(0);
		expect(el.y % 20).toBe(0);
	});

	test("Ctrl/Cmd places the shape exactly where it was drawn, still beautified", () => {
		const host = new Host(20);
		host.sketch(new Sketch(host), host.draw(rectangle(new Rng(2), 303, 247, 217, 123, 7 * DEG)), { mod: true });
		const el = host.only();
		expect(el.angle).toBe(0);
		expect(el.w).not.toBe(220);
		expect(el.x % 20).not.toBe(0);
		expect(el.w).toBeGreaterThan(205);
		expect(el.w).toBeLessThan(228);
	});
});

describe("smart sketch aligns with nearby shapes when the grid is off", () => {
	test("a rectangle drawn a few pixels off a neighbour's left edge and below it lines up with that edge", () => {
		const host = new Host();
		host.addShape("b", "rectangle", 300, 100, 200, 100);
		// Drawn 3 px right of the neighbour's left edge and 3 px under its bottom edge.
		host.sketch(new Sketch(host), host.draw(rectangle(new Rng(8), 303 + 75, 203 + 40, 150, 80, 7 * DEG)));
		const el = host.shapes.find((e) => e.id !== "b")!;
		expect(el.angle).toBe(0);
		expect(el.x).toBeCloseTo(300, 6);
		expect(el.y).toBeCloseTo(200, 6);
		expect(el.w).toBeGreaterThan(140);
		expect(el.w).toBeLessThan(160);
	});

	test("a circle drawn near a neighbour's centre line centres on it", () => {
		const host = new Host();
		host.addShape("b", "rectangle", 300, 100, 200, 100);
		host.sketch(new Sketch(host), host.draw(ellipse(new Rng(9), { cx: 404, cy: 400, a: 46, b: 44, amp: 1.5 })));
		const el = host.shapes.find((e) => e.id !== "b")!;
		expect(el.x + el.w / 2).toBeCloseTo(400, 6);
		// Nothing within reach vertically: the drawn height is kept.
		expect(el.y + el.h / 2).toBeCloseTo(400, 0);
	});

	test("an edge 10 px away is left alone", () => {
		const host = new Host();
		host.addShape("b", "rectangle", 300, 100, 200, 100);
		host.sketch(new Sketch(host), host.draw(rectangle(new Rng(8), 310 + 75, 400, 150, 80)));
		const el = host.shapes.find((e) => e.id !== "b")!;
		expect(el.x).toBeGreaterThan(305);
		expect(el.x).toBeLessThan(315);
	});

	test("the tolerance is 6 screen pixels: 4 units is too far at zoom 2 but close enough at zoom 1", () => {
		const draw = (zoom: number, offset: number) => {
			const host = new Host(null, zoom);
			host.addShape("b", "rectangle", 300, 100, 200, 100);
			host.sketch(new Sketch(host), host.draw(rectangle(new Rng(8), 300 + offset + 75, 400, 150, 80)));
			return host.shapes.find((e) => e.id !== "b")!.x;
		};
		expect(draw(1, 4)).toBeCloseTo(300, 6);
		expect(draw(2, 4)).toBeGreaterThan(302);
		expect(draw(2, 2)).toBeCloseTo(300, 6);
		expect(draw(0.5, 10)).toBeCloseTo(300, 6);
	});
});

describe("smart sketch connectors", () => {
	const arrowHead = (tip: Point): Point[] => [[tip[0] - 26, tip[1] - 20], tip, [tip[0] - 26, tip[1] + 20]];

	function twoBoxes(host: Host) {
		host.addShape("a", "rectangle", 100, 100, 100, 60);
		host.addShape("b", "rectangle", 400, 100, 100, 60);
	}

	test("an arrow between two shapes still binds to both, at any snapping", () => {
		for (const grid of [null, 20]) {
			const host = new Host(grid);
			twoBoxes(host);
			const shaft = segment(new Rng(10), [203, 131], 1.2, 194);
			host.sketch(new Sketch(host), host.draw(shaft, arrowHead([397, 135])));
			const conn = host.shapes.find((e): e is ConnectorElement => e.type === "connector")!;
			expect(conn.start?.elementId).toBe("a");
			expect(conn.end?.elementId).toBe("b");
			expect(conn.endHead).toBe("arrow");
			expect(conn.routing).toBe("straight");
			const pts = absolutePoints(conn);
			// Floating ends sit on the outlines (4 px gap) and the line is level.
			expect(pts[0]![0]).toBeCloseTo(204, 0);
			expect(pts[pts.length - 1]![0]).toBeCloseTo(396, 0);
		}
	});

	test("a free end on the grid: a nearly level line from a shape ends level and on a grid step", () => {
		const host = new Host(20);
		host.addShape("a", "rectangle", 100, 100, 100, 60);
		host.sketch(new Sketch(host), host.draw(segment(new Rng(11), [203, 130], 3, 197), arrowHead([400, 140])));
		const conn = host.shapes.find((e): e is ConnectorElement => e.type === "connector")!;
		expect(conn.start?.elementId).toBe("a");
		expect(conn.end).toBeUndefined();
		const pts = absolutePoints(conn);
		const end = pts[pts.length - 1]!;
		expect(end[0] % 20).toBe(0);
		// The bound start sits on the shape's side port, which is a fraction of a pixel off the drawn start.
		expect(Math.abs(pts[0]![1] - end[1])).toBeLessThan(1);
	});

	test("two free ends: a nearly level line lands exactly on grid points, level", () => {
		const host = new Host(20);
		host.sketch(new Sketch(host), host.draw(segment(new Rng(12), [103, 305], 1.2, 194)));
		const conn = host.shapes.find((e): e is ConnectorElement => e.type === "connector")!;
		const pts = absolutePoints(conn).map(([x, y]) => [x, y]);
		expect(pts).toEqual([
			[100, 300],
			[300, 300],
		]);
	});

	test("a 45 degree line on the grid stays 45 degrees", () => {
		const host = new Host(20);
		host.sketch(new Sketch(host), host.draw(segment(new Rng(13), [102, 98], 43, 270)));
		const conn = host.shapes.find((e): e is ConnectorElement => e.type === "connector")!;
		const [a, b] = absolutePoints(conn);
		expect(a![0] % 20).toBe(0);
		expect(a![1] % 20).toBe(0);
		expect(b![0] % 20).toBe(0);
		expect(b![0] - a![0]).toBeCloseTo(b![1] - a![1], 6);
	});

	test("grid off: free ends are not moved, but the line is still straightened", () => {
		const host = new Host();
		host.sketch(new Sketch(host), host.draw(segment(new Rng(12), [103, 305], 1.2, 194)));
		const conn = host.shapes.find((e): e is ConnectorElement => e.type === "connector")!;
		const [a, b] = absolutePoints(conn);
		expect(a![1]).toBe(b![1]);
		expect(a![0] % 20).not.toBe(0);
		expect(Math.abs(b![0] - a![0] - 194)).toBeLessThan(2);
	});

	test("Shift snaps a line to 15 degree steps", () => {
		const host = new Host();
		host.sketch(new Sketch(host), host.draw(segment(new Rng(14), [100, 400], 37, 250)), { shift: true });
		const conn = host.shapes.find((e): e is ConnectorElement => e.type === "connector")!;
		const [a, b] = absolutePoints(conn);
		expect(Math.atan2(b![1] - a![1], b![0] - a![0]) / DEG).toBeCloseTo(30, 6);
	});
});

describe("smart sketch uses the board defaults", () => {
	test("a cleaned shape and connector are clean and sans, with the pencil's colour and width", () => {
		const host = new Host();
		const [id] = host.draw(rectangle(new Rng(2), 300, 250, 220, 120));
		host.store.update([id!], () => ({
			style: { ...host.store.get(id!)!.style, stroke: "#e03131", strokeWidth: 4, roughness: 2, fontFamily: "hand" },
		}));
		host.sketch(new Sketch(host), [id!]);
		expect(host.only().style).toMatchObject({
			stroke: "#e03131",
			strokeWidth: 4,
			roughness: 0,
			fontFamily: "sans",
			fill: "transparent",
			fillStyle: "none",
		});

		const line = new Host();
		line.sketch(new Sketch(line), line.draw(segment(new Rng(12), [103, 305], 1.2, 194)));
		expect(line.only().style).toMatchObject({ roughness: 0, fontFamily: "sans" });
	});

	test("choosing hand-drawn as the default makes the result hand-drawn", () => {
		const host = new Host();
		host.store.setDefaults({ style: { ...host.store.state.defaults.style, roughness: 1, fontFamily: "hand" } });
		host.sketch(new Sketch(host), host.draw(rectangle(new Rng(2), 300, 250, 220, 120)));
		expect(host.only().style).toMatchObject({ roughness: 1, fontFamily: "hand" });
	});
});

describe("smart sketch history", () => {
	test("undo is one step and brings back the original strokes exactly", () => {
		const host = new Host(20);
		host.addShape("b", "rectangle", 600, 100, 100, 60);
		const strokes = [ellipse(new Rng(1), { cx: 410, cy: 305, a: 52, b: 47, amp: 2 })];
		const ids = host.draw(...strokes);
		const before = host.store.elements;
		const steps = host.history.size;
		host.sketch(new Sketch(host), ids);
		expect(host.history.size).toBe(steps + 1);
		expect(host.shapes.some((e) => e.type === "shape" && e.shape === "ellipse")).toBe(true);
		expect([...host.store.state.selection]).toHaveLength(1);

		host.history.undo();
		expect(host.store.elements).toEqual(before);
		expect(host.store.elements.filter((e) => e.type === "freedraw").map((e) => e.id)).toEqual(ids);
		host.history.redo();
		expect(host.shapes.some((e) => e.type === "shape" && e.shape === "ellipse")).toBe(true);
	});

	test("undo of a sketched connector returns the strokes and leaves the shapes alone", () => {
		const host = new Host(20);
		host.addShape("a", "rectangle", 100, 100, 100, 60);
		host.addShape("b", "rectangle", 400, 100, 100, 60);
		const ids = host.draw(segment(new Rng(10), [203, 131], 1.2, 194), [
			[371, 115],
			[397, 135],
			[371, 155],
		]);
		const before = host.store.elements;
		host.sketch(new Sketch(host), ids);
		expect(host.shapes.some((e) => e.type === "connector")).toBe(true);
		host.history.undo();
		expect(host.store.elements).toEqual(before);
	});

	test("a candidate carries the Shift and Ctrl/Cmd state, and applying it later cleans the drawing the same way", () => {
		const host = new Host();
		const sk = new Sketch(host);
		const ids = host.draw(ellipse(new Rng(15), { cx: 300, cy: 300, a: 130, b: 75 }));
		sk.add(ids[0]!, { shift: true, mod: true });
		const rec = sk.flush()!;
		expect(rec.kind).toBe("ellipse");
		// Confident: applied straight away, no candidate.
		expect(host.events).toHaveLength(0);
		const placed = host.only();
		expect(placed.w).toBe(placed.h);
		// The same strokes as a candidate, as the UI would hand one back.
		const again = new Host();
		const ids2 = again.draw(ellipse(new Rng(15), { cx: 300, cy: 300, a: 130, b: 75 }));
		const el = new Sketch(again).apply({ elementIds: ids2, recognition: rec, force: true, snap: false });
		expect(el).not.toBeNull();
		expect(el!.w).toBe(el!.h);
		expect(elementBounds(el!).w).toBe(el!.w);
	});
});
