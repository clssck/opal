import { describe, expect, test } from "bun:test";
import { DEFAULT_STYLE, createScene, type Asset } from "@opal/canvas-model";
import { createConnector, createFreedraw, createImage, createShape } from "../src/ops";
import { Store, defaultDefaults } from "../src/store";

describe("new-element defaults", () => {
	test("a new board draws clean (roughness 0) in the sans font", () => {
		for (const d of [defaultDefaults(), new Store(createScene()).state.defaults]) {
			expect(d.style.roughness).toBe(0);
			expect(d.style.fontFamily).toBe("sans");
		}
	});

	test("shapes, connectors, images and ink created from the defaults carry them", () => {
		const d = new Store(createScene()).state.defaults;
		const asset: Asset = { id: "a", mime: "image/svg+xml", data: "<svg/>", width: 10, height: 10 };
		const made = [
			createShape("rectangle", { x: 0, y: 0, w: 100, h: 50 }, d),
			createConnector(
				[
					[0, 0],
					[100, 0],
				],
				d,
			),
			createImage(asset, { x: 0, y: 0, w: 64, h: 64 }, d),
			createFreedraw(
				[
					[0, 0],
					[10, 10],
				],
				[],
				d,
			),
		];
		for (const el of made) expect(el.style).toMatchObject({ roughness: 0, fontFamily: "sans" });
	});

	test("hand-drawn stays selectable: defaults take roughness 1 and the hand font", () => {
		const store = new Store(createScene());
		store.setDefaults({ style: { ...store.state.defaults.style, roughness: 1, fontFamily: "hand" } });
		const el = createShape("ellipse", { x: 0, y: 0, w: 10, h: 10 }, store.state.defaults);
		expect(el.style).toMatchObject({ roughness: 1, fontFamily: "hand" });
	});

	test("the base stored styles are written against is unchanged, so existing boards keep their look", () => {
		expect(DEFAULT_STYLE).toMatchObject({ roughness: 1, fontFamily: "hand", fontSize: 20 });
	});
});
