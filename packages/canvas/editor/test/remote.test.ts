import { describe, expect, test } from "bun:test";
import { createScene, type Element, type ShapeElement } from "@opal/canvas-model";
import { History } from "../src/history";
import { Store } from "../src/store";
import { createShape, defaultsForTest } from "./helpers";

const d = defaultsForTest();
const roughOff = { ...d, style: { ...d.style, roughness: 0 as const } };

function rect(id: string, x: number, y: number): ShapeElement {
	return { ...createShape("rectangle", { x, y, w: 100, h: 60 }, roughOff), id };
}

function storeWith(...els: Element[]): Store {
	const scene = createScene();
	scene.elements.push(...els);
	return new Store(scene);
}

describe("remote apply", () => {
	test("replaces, inserts after the named element, removes and reorders; never creates an undo step", () => {
		const store = storeWith(rect("a", 0, 0), rect("b", 100, 0), rect("c", 200, 0));
		const h = new History(store);
		store.setSelection(["c"]);
		store.applyRemote({
			elements: [{ ...rect("a", 50, 0), version: 5 }, rect("n", 0, 90)],
			removed: ["c"],
			after: { n: "a" },
		});
		expect(store.elements.map((e) => e.id)).toEqual(["a", "n", "b"]);
		expect(store.get("a")?.x).toBe(50);
		expect([...store.state.selection]).toEqual([]);
		store.applyRemote({ elements: [], removed: [], order: ["b", "a"] });
		expect(store.elements.map((e) => e.id)).toEqual(["b", "a", "n"]);
		expect(h.canUndo).toBe(false);
	});

	test("undo reverts only what the step changed and keeps collaborators' concurrent edits", () => {
		const store = storeWith(rect("a", 0, 0), rect("b", 100, 0));
		const h = new History(store);
		h.transact("move a", () => store.update(["a"], (e) => ({ x: e.x + 40 })));
		// A collaborator moves b and adds c while this user's step sits on the undo stack.
		store.applyRemote({ elements: [{ ...rect("b", 999, 0), version: 7 }, rect("c", 0, 200)], removed: [] });
		h.undo();
		expect(store.get("a")?.x).toBe(0);
		expect(store.get("b")?.x).toBe(999);
		expect(store.get("c")).toBeDefined();
		h.redo();
		expect(store.get("a")?.x).toBe(40);
		expect(store.get("b")?.x).toBe(999);
		expect(store.get("c")).toBeDefined();
	});

	test("undoing a delete restores the element where it was while keeping elements added by others", () => {
		const store = storeWith(rect("a", 0, 0), rect("b", 100, 0), rect("c", 200, 0));
		const h = new History(store);
		store.setSelection(["b"]);
		h.transact("delete b", () => store.remove(["b"]));
		store.applyRemote({ elements: [rect("z", 0, 300)], removed: [] });
		h.undo();
		expect(store.elements.map((e) => e.id)).toEqual(["a", "b", "c", "z"]);
	});

	test("undoing a reorder puts the order back without disturbing an element added meanwhile", () => {
		const store = storeWith(rect("a", 0, 0), rect("b", 100, 0), rect("c", 200, 0));
		const h = new History(store);
		h.transact("to front", () => store.setElements([store.elements[1]!, store.elements[2]!, store.elements[0]!]));
		store.applyRemote({ elements: [rect("z", 0, 300)], removed: [] });
		h.undo();
		expect(store.elements.map((e) => e.id)).toEqual(["a", "b", "c", "z"]);
	});
});
