import { describe, expect, test } from "bun:test";
import { createScene, type Asset, type ShapeElement } from "@opal/canvas-model";
import { inFrame } from "../src/actions";
import { History } from "../src/history";
import { createFrame, createFreedraw } from "../src/ops";
import { connectExisting, connectNew, connectToTarget } from "../src/connect";
import { findBindTarget } from "../src/binding";
import { Store } from "../src/store";
import { createImage, createShape, defaultsForTest } from "./helpers";

const d = defaultsForTest();
const asset: Asset = {
	id: "a1",
	mime: "image/svg+xml",
	data: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>",
	width: 64,
	height: 64,
};

describe("an element created inside a frame becomes the frame's child", () => {
	test("an icon whose centre is inside a frame joins it, one outside does not, and the topmost frame wins", () => {
		const outer = createFrame({ x: 0, y: 0, w: 1000, h: 600 }, d);
		const inner = createFrame({ x: 100, y: 100, w: 300, h: 200 }, d);
		const elements = [outer, inner];
		const inside = createImage(asset, { x: 150, y: 150, w: 64, h: 64 }, d);
		expect(inFrame(elements, inside).frameId).toBe(inner.id);
		const inOuterOnly = createImage(asset, { x: 700, y: 300, w: 64, h: 64 }, d);
		expect(inFrame(elements, inOuterOnly).frameId).toBe(outer.id);
		const outside = createImage(asset, { x: 1500, y: 300, w: 64, h: 64 }, d);
		expect(inFrame(elements, outside)).toBe(outside);
		// An icon that straddles the border belongs to the frame holding its centre.
		const straddling = createImage(asset, { x: 980, y: 300, w: 64, h: 64 }, d);
		expect(inFrame(elements, straddling).frameId).toBeUndefined();
	});

	test("an element that already has a frame, and a frame itself, are left alone", () => {
		const outer = createFrame({ x: 0, y: 0, w: 1000, h: 600 }, d);
		const other = createFrame({ x: 2000, y: 0, w: 500, h: 500 }, d);
		const owned = { ...createImage(asset, { x: 150, y: 150, w: 64, h: 64 }, d), frameId: other.id };
		expect(inFrame([outer, other], owned)).toBe(owned);
		const nested = createFrame({ x: 100, y: 100, w: 200, h: 200 }, d);
		expect(inFrame([outer], nested)).toBe(nested);
	});

	test("a pencil stroke drawn in a frame joins it", () => {
		const frame = createFrame({ x: 0, y: 0, w: 400, h: 400 }, d);
		const stroke = createFreedraw(
			[
				[100, 100],
				[200, 180],
			],
			[],
			d,
		);
		expect(inFrame([frame], stroke).frameId).toBe(frame.id);
	});
});

describe("quick-connect inside a frame", () => {
	const frame = createFrame({ x: 0, y: 0, w: 1200, h: 800 }, d);
	const inFrameShape = { ...createShape("rectangle", { x: 100, y: 100, w: 160, h: 80 }, d), frameId: frame.id };
	const board = (...rest: ShapeElement[]) => {
		const store = new Store(createScene());
		store.setElements([frame, inFrameShape, ...rest]);
		return { store, history: new History(store) };
	};

	test("a new node and its connector are children of the frame their centre is in", () => {
		const host = board();
		const made = connectNew(host, inFrameShape.id, "right", { spec: { kind: "shape", shape: "ellipse" } })!;
		expect(made.node.frameId).toBe(frame.id);
		expect(made.connector.frameId).toBe(frame.id);
		expect(host.store.elements.filter((e) => e.frameId === frame.id).map((e) => e.id)).toEqual([
			inFrameShape.id,
			made.node.id,
			made.connector.id,
		]);
	});

	test("a node dropped outside every frame stays free", () => {
		const host = board();
		const made = connectNew(host, inFrameShape.id, "right", {
			spec: { kind: "shape", shape: "ellipse" },
			at: [3000, 3000],
		})!;
		expect(made.node.frameId).toBeUndefined();
	});

	test("a connector drawn between two nodes in a frame, by handle or by dropping on one, joins the frame", () => {
		const second = { ...createShape("rectangle", { x: 500, y: 100, w: 160, h: 80 }, d), frameId: frame.id };
		const host = board(second);
		expect(connectExisting(host, inFrameShape.id, second.id)!.frameId).toBe(frame.id);
		const target = findBindTarget(host.store.elements, [580, 140], 4)!;
		expect(connectToTarget(host, inFrameShape.id, target, "right")!.frameId).toBe(frame.id);
	});
});
