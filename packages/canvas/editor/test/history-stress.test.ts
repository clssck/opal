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

describe("history across undo, redo and failures", () => {
	test("a burst of same-key edits is sealed by undo and redo, so the next edit is its own step", () => {
		let t = 0;
		const store = storeWith(rect("a", 0, 0));
		const h = new History(store, { now: () => t, coalesceMs: 500 });
		const nudge = () => h.transact("nudge", () => store.update(["a"], (e) => ({ x: e.x + 1 })), "nudge");
		nudge();
		t = 100;
		nudge();
		h.undo();
		h.redo();
		t = 200;
		nudge();
		expect(h.size).toBe(2);
		h.undo();
		expect(store.get("a")?.x).toBe(2);
		h.undo();
		expect(store.get("a")?.x).toBe(0);
		expect(h.canUndo).toBe(false);
		h.redo();
		h.redo();
		expect(store.get("a")?.x).toBe(3);
	});

	test("a step that throws part way is still recorded, so undo takes back what it changed", () => {
		const store = storeWith(rect("a", 0, 0), rect("b", 100, 0));
		const h = new History(store);
		expect(() =>
			h.transact("move both", () => {
				store.update(["a"], () => ({ x: 50 }));
				throw new Error("boom");
			}),
		).toThrow("boom");
		expect(store.get("a")?.x).toBe(50);
		expect(h.canUndo).toBe(true);
		h.undo();
		expect(store.get("a")?.x).toBe(0);
		h.redo();
		expect(store.get("a")?.x).toBe(50);
	});

	test("undo and redo of a delete restore the selection that existed on each side of the step", () => {
		const store = storeWith(rect("a", 0, 0), rect("b", 100, 0), rect("c", 200, 0));
		const h = new History(store);
		store.setSelection(["a", "b"]);
		h.transact("delete", () => {
			store.remove(["a", "b"]);
			store.setSelection(["c"]);
		});
		expect([...store.state.selection]).toEqual(["c"]);
		h.undo();
		expect(store.elements.map((e) => e.id)).toEqual(["a", "b", "c"]);
		expect([...store.state.selection].sort()).toEqual(["a", "b"]);
		h.redo();
		expect(store.elements.map((e) => e.id)).toEqual(["c"]);
		expect([...store.state.selection]).toEqual(["c"]);
	});

	test("redo after a collaborator removed an element the step edited does not resurrect it", () => {
		const store = storeWith(rect("a", 0, 0), rect("b", 100, 0));
		const h = new History(store);
		h.transact("move b", () => store.update(["b"], (e) => ({ x: e.x + 10 })));
		h.undo();
		store.applyRemote({ elements: [], removed: ["b"] });
		h.redo();
		expect(store.elements.map((e) => e.id)).toEqual(["a"]);
		h.undo();
		expect(store.elements.map((e) => e.id)).toEqual(["a"]);
	});

	test("many undos and redos over a long run return to exactly the same scene", () => {
		const store = storeWith(rect("a", 0, 0));
		const h = new History(store, { coalesceMs: 0 });
		const states: Element[][] = [store.elements];
		for (let i = 0; i < 30; i++) {
			h.transact("step", () => {
				if (i % 3 === 0) store.add([rect(`n${i}`, i, 0)]);
				else if (i % 3 === 1) store.update(["a"], (e) => ({ y: e.y + i }));
				else store.remove([store.elements[store.elements.length - 1]!.id]);
			});
			states.push(store.elements);
		}
		for (let i = states.length - 2; i >= 0; i--) {
			h.undo();
			expect(store.elements).toEqual(states[i]!);
		}
		for (let i = 1; i < states.length; i++) {
			h.redo();
			expect(store.elements).toEqual(states[i]!);
		}
		expect(h.canRedo).toBe(false);
	});
});
