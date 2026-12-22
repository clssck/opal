import { describe, expect, test } from "bun:test";
import {
	addSlide,
	clearStepIds,
	createScene,
	DEFAULT_STYLE,
	hiddenAtStep,
	moveSlide,
	removeSlide,
	resolveSlides,
	setSlideNotes,
	setSlideStep,
	type Element,
	type Scene,
} from "../src";

function el(id: string, type: "frame" | "shape", frameId?: string): Element {
	const base = {
		id,
		x: 0,
		y: 0,
		w: 10,
		h: 10,
		angle: 0,
		style: { ...DEFAULT_STYLE },
		groupIds: [],
		locked: false,
		version: 1,
		...(frameId ? { frameId } : {}),
	};
	return type === "frame" ? { ...base, type: "frame", name: id } : { ...base, type: "shape", shape: "rectangle" };
}

function sceneWithFrames(): Scene {
	return {
		...createScene(),
		elements: [
			el("f1", "frame"),
			el("f2", "frame"),
			el("f3", "frame"),
			el("a", "shape", "f1"),
			el("b", "shape", "f1"),
			el("c", "shape", "f1"),
		],
	};
}

describe("presentation helpers", () => {
	test("addSlide only accepts existing frames once, and resolveSlides skips deleted frames", () => {
		let scene = addSlide(sceneWithFrames(), "f1");
		scene = addSlide(scene, "f1");
		scene = addSlide(scene, "a");
		scene = addSlide(scene, "nope");
		scene = addSlide(scene, "f3");
		expect(scene.presentation?.slides.map((s) => s.frameId)).toEqual(["f1", "f3"]);
		const without = { ...scene, elements: scene.elements.filter((e) => e.id !== "f1") };
		expect(resolveSlides(without).map((r) => r.frame.id)).toEqual(["f3"]);
	});

	test("moveSlide reorders and removeSlide drops", () => {
		let scene = sceneWithFrames();
		for (const id of ["f1", "f2", "f3"]) scene = addSlide(scene, id);
		scene = moveSlide(scene, 2, 0);
		expect(scene.presentation?.slides.map((s) => s.frameId)).toEqual(["f3", "f1", "f2"]);
		expect(moveSlide(scene, 0, 9)).toBe(scene);
		scene = removeSlide(scene, "f1");
		expect(scene.presentation?.slides.map((s) => s.frameId)).toEqual(["f3", "f2"]);
	});

	test("steps reveal elements one step at a time and an element lives in one step only", () => {
		let scene = addSlide(sceneWithFrames(), "f1");
		scene = setSlideStep(scene, "f1", 1, ["a"], "fade");
		scene = setSlideStep(scene, "f1", 2, ["b"], "appear");
		const slide = scene.presentation!.slides[0]!;
		expect([...hiddenAtStep(slide, 0)].sort()).toEqual(["a", "b"]);
		expect([...hiddenAtStep(slide, 1)]).toEqual(["b"]);
		expect(hiddenAtStep(slide, 2).size).toBe(0);

		// moving `a` into step 2 empties step 1, which disappears, so `b`/`a` become the single step
		scene = setSlideStep(scene, "f1", 2, ["a"]);
		const moved = scene.presentation!.slides[0]!;
		expect(moved.steps).toEqual([{ ids: ["b", "a"], effect: "appear" }]);

		scene = clearStepIds(scene, "f1", ["a", "b"]);
		expect(scene.presentation!.slides[0]!.steps).toBeUndefined();
	});

	test("notes are stored, bounded and cleared when empty", () => {
		let scene = addSlide(sceneWithFrames(), "f2");
		scene = setSlideNotes(scene, "f2", "say hi");
		expect(scene.presentation!.slides[0]!.notes).toBe("say hi");
		scene = setSlideNotes(scene, "f2", "");
		expect("notes" in scene.presentation!.slides[0]!).toBe(false);
	});
});
