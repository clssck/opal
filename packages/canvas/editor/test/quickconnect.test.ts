import { describe, expect, test } from "bun:test";
import {
	absolutePoints,
	createScene,
	elementBounds,
	type Asset,
	type ConnectorElement,
	type Element,
	type ImageElement,
	type ShapeElement,
} from "@opal/canvas-model";
import { History } from "../src/history";
import { findBindTarget } from "../src/binding";
import { NODE_GAP, connectExisting, connectNew, connectToTarget, planSlot, sideToward, slotGap } from "../src/connect";
import { footprint, handleAt, handlePosition, neighbourInDirection } from "../src/quickconnect";
import { Store } from "../src/store";
import { createConnector, createImage, createShape, defaultsForTest } from "./helpers";

function board(...shapes: ShapeElement[]): { store: Store; history: History } {
	const store = new Store(createScene());
	store.setElements(shapes);
	return { store, history: new History(store) };
}

const box = (x: number, y: number, w = 160, h = 80) => createShape("rectangle", { x, y, w, h }, defaultsForTest());
const connectors = (els: readonly Element[]): ConnectorElement[] =>
	els.filter((e): e is ConnectorElement => e.type === "connector");
const overlap = (a: Element, b: Element): boolean => {
	const p = footprint(a);
	const q = footprint(b);
	return p.x < q.x + q.w && p.x + p.w > q.x && p.y < q.y + q.h && p.y + p.h > q.y;
};

describe("quick-connect", () => {
	test("adds a same-size, same-style node a gap to the right, aligned, with a bound connector", () => {
		const a = { ...box(100, 100, 180, 90), style: { ...defaultsForTest().style, fill: "#ffd8a8" } };
		const { store, history } = board(a);
		const made = connectNew({ store, history }, a.id, "right");
		expect(made).not.toBeNull();
		const { node, connector } = made!;
		expect(node.type).toBe("shape");
		expect(node.w).toBe(180);
		expect(node.h).toBe(90);
		expect(node.style.fill).toBe("#ffd8a8");
		expect(node.x).toBe(a.x + a.w + 180);
		expect(node.y).toBe(a.y);
		expect(connector.start).toMatchObject({ elementId: a.id, anchor: [1, 0.5] });
		expect(connector.end).toMatchObject({ elementId: node.id, anchor: [0, 0.5] });
		const pts = absolutePoints(connector);
		expect(pts[0]![0]).toBeCloseTo(a.x + a.w + 4, 0);
		expect(pts[pts.length - 1]![0]).toBeCloseTo(node.x - 4, 0);
		expect(store.state.selection).toEqual(new Set([node.id]));
		expect(history.size).toBe(1);
	});

	test("avoids overlapping nodes that already sit in the slot and fans out below, then above", () => {
		const a = box(0, 0);
		const { store, history } = board(a);
		const host = { store, history };
		const made = [1, 2, 3].map(() => connectNew(host, a.id, "right")!.node);
		const all = store.elements.filter((e) => e.type === "shape");
		expect(all).toHaveLength(4);
		for (let i = 0; i < all.length; i++)
			for (let j = i + 1; j < all.length; j++) expect(overlap(all[i]!, all[j]!)).toBe(false);
		expect(made[0]!.y).toBe(0);
		expect(made[1]!.y).toBeGreaterThan(0);
		expect(made[2]!.y).toBeLessThan(0);
		expect(connectors(store.elements)).toHaveLength(3);
	});

	test("a drop point places the node there, leaves by the dragged handle and arrives on the side facing the source", () => {
		const a = box(0, 0);
		const { store, history } = board(a);
		const { node, connector } = connectNew({ store, history }, a.id, "right", { at: [140, 400], label: "Mart" })!;
		expect(elementBounds(node).x + node.w / 2).toBeCloseTo(140);
		expect(elementBounds(node).y + node.h / 2).toBeCloseTo(400);
		expect(node.type === "shape" && node.label?.text).toBe("Mart");
		expect(connector.start?.anchor).toEqual([1, 0.5]);
		expect(connector.end?.anchor).toEqual([0.5, 0]);
	});

	test("Tab chain: five nodes to the right, aligned, each bound to the previous", () => {
		const first = box(0, 0);
		const { store, history } = board(first);
		const host = { store, history };
		let last = first.id;
		for (let i = 0; i < 4; i++) last = connectNew(host, last, "right")!.node.id;
		const nodes = store.elements.filter((e) => e.type === "shape");
		expect(nodes).toHaveLength(5);
		expect(nodes.map((n) => n.x)).toEqual([0, 1, 2, 3, 4].map((i) => i * (160 + 160)));
		expect(new Set(nodes.map((n) => n.y)).size).toBe(1);
		const links = connectors(store.elements).map((c) => [c.start?.elementId, c.end?.elementId]);
		expect(links).toEqual(nodes.slice(0, 4).map((n, i) => [n.id, nodes[i + 1]!.id]));
		expect(history.size).toBe(4);
	});

	test("Shift+Tab goes below", () => {
		const a = box(0, 0);
		const { store, history } = board(a);
		const { node } = connectNew({ store, history }, a.id, "down")!;
		expect(node.x).toBe(0);
		expect(node.y).toBe(a.h + NODE_GAP + 8);
	});

	test("a 220x100 source gets its neighbour about one width away on the same centre line, at least 80px of connector visible", () => {
		const a = box(0, 0, 220, 100);
		const { store, history } = board(a);
		const { node, connector } = connectNew({ store, history }, a.id, "right")!;
		expect(node.x - (a.x + a.w)).toBe(220);
		expect(node.y + node.h / 2).toBe(a.y + a.h / 2);
		const pts = absolutePoints(connector);
		expect(pts[pts.length - 1]![0] - pts[0]![0]).toBeGreaterThanOrEqual(NODE_GAP);
		const below = connectNew({ store, history }, a.id, "down")!;
		expect(below.node.x + below.node.w / 2).toBe(a.x + a.w / 2);
		const bp = absolutePoints(below.connector);
		expect(bp[bp.length - 1]![1] - bp[0]![1]).toBeGreaterThanOrEqual(NODE_GAP);
		expect(slotGap(a, "left")).toBe(220);
		expect(slotGap(a, "up")).toBe(NODE_GAP + 8);
	});

	test("a very wide source does not push its neighbour further than the gap cap", () => {
		expect(slotGap(box(0, 0, 900, 90), "right")).toBe(240);
		expect(slotGap(box(0, 0, 40, 40), "right")).toBe(NODE_GAP + 8);
	});

	test("a captioned icon added above keeps its caption clear of the source", () => {
		const a = box(0, 0, 220, 100);
		const { store, history } = board(a);
		const asset: Asset = { id: "ast", mime: "image/svg+xml", data: "<svg/>", width: 64, height: 64 };
		const { node } = connectNew({ store, history }, a.id, "up", { spec: { kind: "image", asset }, label: "dbt" })!;
		expect(node.y + node.h + 30).toBeLessThanOrEqual(a.y - 88);
		expect(node.x + node.w / 2).toBe(a.x + a.w / 2);
	});

	test("one undo removes the node and its connector together", () => {
		const a = box(0, 0);
		const { store, history } = board(a);
		const before = store.elements;
		connectNew({ store, history }, a.id, "right");
		history.undo();
		expect(store.elements).toBe(before);
	});

	test("tables, locked shapes and unknown ids cannot be connected from", () => {
		const locked = { ...box(0, 0), locked: true };
		const { store, history } = board(locked);
		expect(connectNew({ store, history }, locked.id, "right")).toBeNull();
		expect(connectNew({ store, history }, "nope", "right")).toBeNull();
		expect(store.elements).toHaveLength(1);
	});

	test("planSlot slides outward when a whole column is taken", () => {
		const a = box(0, 0);
		const wall = Array.from({ length: 9 }, (_, i) => box(240, -400 + i * 100, 160, 90));
		const slot = planSlot([a, ...wall], a, "right", { w: 160, h: 80 });
		for (const w of wall) expect(overlap({ ...a, ...slot } as Element, w)).toBe(false);
	});

	test("a handle dropped on a node binds a connector from the dragged side to that node and is one undo step", () => {
		const a = box(0, 0);
		const b = box(400, 300);
		const { store, history } = board(a, b);
		const target = findBindTarget(store.elements, [480, 340], 10);
		expect(target?.el.id).toBe(b.id);
		const before = store.elements;
		const c = connectToTarget({ store, history }, a.id, target!, "down")!;
		expect(c.start).toMatchObject({ elementId: a.id, anchor: [0.5, 1] });
		expect(c.end?.elementId).toBe(b.id);
		expect(store.elements).toHaveLength(3);
		expect(connectToTarget({ store, history }, a.id, { el: a }, "down")).toBeNull();
		history.undo();
		expect(store.elements).toBe(before);
	});

	test("connectExisting links two nodes with a bound connector", () => {
		const a = box(0, 0);
		const b = box(400, 300);
		const { store, history } = board(a, b);
		const c = connectExisting({ store, history }, a.id, b.id)!;
		expect(c.start?.elementId).toBe(a.id);
		expect(c.end?.elementId).toBe(b.id);
		expect(connectExisting({ store, history }, a.id, a.id)).toBeNull();
	});
});

describe("quick-connect keeps the diagram's look", () => {
	const d = defaultsForTest();
	const asset: Asset = { id: "ast", mime: "image/svg+xml", data: "<svg/>", width: 64, height: 64 };
	/** A Power BI icon styled unlike the board defaults: sans 14 px dark grey caption below, clean lines. */
	const powerBi = (): ImageElement => ({
		...createImage(asset, { x: 100, y: 100, w: 72, h: 72 }, d),
		style: {
			...d.style,
			fontFamily: "sans",
			fontSize: 14,
			textColor: "#343a40",
			roughness: 0,
			stroke: "#495057",
			strokeWidth: 1.5,
			fill: "transparent",
			fillStyle: "none",
		},
		label: { text: "Power BI", position: "below" },
	});
	const clean = (): ConnectorElement => ({
		...createConnector(
			[
				[0, 0],
				[10, 0],
			],
			d,
			{ routing: "straight", startHead: "none", endHead: "triangle" },
		),
		style: { ...d.style, roughness: 0, stroke: "#868e96", strokeWidth: 1.25, strokeStyle: "dashed", radius: 0 },
	});

	test("an icon added from an icon node copies its label style, caption position and box size", () => {
		const source = powerBi();
		const { store, history } = board();
		store.setElements([source]);
		const { node } = connectNew({ store, history }, source.id, "right", {
			spec: { kind: "image", asset: { ...asset, id: "bi-dashboard" } },
			label: "BI Dashboard",
		})!;
		expect(node.type).toBe("image");
		expect(node.style).toEqual(source.style);
		expect(node.style).toMatchObject({ fontFamily: "sans", fontSize: 14, textColor: "#343a40", roughness: 0 });
		expect(node.label).toEqual({ text: "BI Dashboard", position: "below" });
		expect({ w: node.w, h: node.h }).toEqual({ w: source.w, h: source.h });
	});

	test("the same holds for a plain copy of the node", () => {
		const source = powerBi();
		const { store, history } = board();
		store.setElements([source]);
		const { node } = connectNew({ store, history }, source.id, "right", { label: "Next" })!;
		expect(node.style).toEqual(source.style);
		expect(node.label).toEqual({ text: "Next", position: "below" });
		expect({ w: node.w, h: node.h }).toEqual({ w: source.w, h: source.h });
	});

	test("the connector copies an existing connector of the source: style, routing and heads", () => {
		const source = powerBi();
		const other = box(500, 100);
		const sibling: ConnectorElement = {
			...clean(),
			id: "sibling",
			start: { elementId: source.id, gap: 4 },
			end: { elementId: other.id, gap: 4 },
		};
		const { store, history } = board(other);
		store.setElements([source, other, sibling]);
		const { connector } = connectNew({ store, history }, source.id, "down", {
			spec: { kind: "image", asset: { ...asset, id: "bi-dashboard" } },
			label: "BI Dashboard",
		})!;
		expect(connector.style).toEqual(sibling.style);
		expect(connector.routing).toBe("straight");
		expect(connector.startHead).toBe("none");
		expect(connector.endHead).toBe("triangle");
		expect(connector.start?.elementId).toBe(source.id);
	});

	test("a connector arriving at the source is used when none leaves it", () => {
		const source = powerBi();
		const other = box(-400, 100);
		const incoming: ConnectorElement = {
			...clean(),
			id: "incoming",
			start: { elementId: other.id, gap: 4 },
			end: { elementId: source.id, gap: 4 },
		};
		const { store, history } = board(other);
		store.setElements([other, source, incoming]);
		const { connector } = connectNew({ store, history }, source.id, "right")!;
		expect(connector.style).toEqual(incoming.style);
	});

	test("with no connector to copy the defaults style the connector", () => {
		const source = powerBi();
		const { store, history } = board();
		store.setElements([source]);
		const { connector } = connectNew({ store, history }, source.id, "right")!;
		const expected = createConnector(
			[
				[0, 0],
				[10, 0],
			],
			d,
		);
		expect(connector.style).toEqual(expected.style);
		expect(connector.routing).toBe(expected.routing);
		expect(connector.endHead).toBe(expected.endHead);
	});

	test("a different kind of node takes the text and outline look but not the fill", () => {
		const source: ShapeElement = {
			...box(0, 0),
			style: {
				...d.style,
				fontFamily: "sans",
				fontSize: 14,
				textColor: "#343a40",
				roughness: 0,
				fill: "#ffd8a8",
				fillStyle: "solid",
				radius: 12,
			},
		};
		const { store, history } = board(source);
		const { node } = connectNew({ store, history }, source.id, "right", {
			spec: { kind: "image", asset },
			label: "dbt",
		})!;
		expect(node.style).toMatchObject({
			fontFamily: "sans",
			fontSize: 14,
			textColor: "#343a40",
			roughness: 0,
			fill: "transparent",
			fillStyle: "none",
		});
		// Not the source's centred caption: an icon keeps its own default (below).
		expect(node.label).toEqual({ text: "dbt" });
	});

	test("connecting two existing nodes and dropping on a node also use the source's connector style", () => {
		const a = box(0, 0);
		const b = box(400, 0);
		const c = box(400, 300);
		const sibling: ConnectorElement = {
			...clean(),
			id: "sibling",
			start: { elementId: a.id, gap: 4 },
			end: { elementId: b.id, gap: 4 },
		};
		const { store, history } = board(a, b, c);
		store.setElements([a, b, c, sibling]);
		expect(connectExisting({ store, history }, a.id, c.id)!.style).toEqual(sibling.style);
		const target = findBindTarget(store.elements, [480, 340], 4)!;
		expect(connectToTarget({ store, history }, a.id, target, "right")!.style).toEqual(sibling.style);
	});
});

describe("navigation and handles", () => {
	test("Alt+arrow finds the connected neighbour in that direction", () => {
		const a = box(0, 0);
		const { store, history } = board(a);
		const host = { store, history };
		const right = connectNew(host, a.id, "right")!.node;
		const below = connectNew(host, a.id, "down")!.node;
		expect(neighbourInDirection(store.elements, a.id, "right")).toBe(right.id);
		expect(neighbourInDirection(store.elements, a.id, "down")).toBe(below.id);
		expect(neighbourInDirection(store.elements, a.id, "up")).toBeNull();
		expect(neighbourInDirection(store.elements, right.id, "left")).toBe(a.id);
	});

	test("handles sit outside the sides and are hit within their radius", () => {
		const a = box(0, 0, 160, 80);
		const p = handlePosition(a, "right", 1, false);
		expect(p[0]).toBeCloseTo(160 + 24);
		expect(p[1]).toBeCloseTo(40);
		expect(handleAt(a, [p[0] + 5, p[1]], 1, false)).toBe("right");
		expect(handleAt(a, [80, 40], 1, false)).toBeNull();
		expect(handlePosition(a, "up", 1, true)[1]).toBeLessThan(handlePosition(a, "up", 1, false)[1]);
	});

	test("sideToward picks the dominant axis", () => {
		expect(sideToward([0, 0], [100, 20])).toBe("right");
		expect(sideToward([0, 0], [-10, -90])).toBe("up");
	});
});
