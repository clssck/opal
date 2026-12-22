import { describe, expect, test } from "bun:test";
import { createScene, type Asset, type ImageElement, type Scene } from "@opal/canvas-model";
import { neededIcons, planIconReplacements } from "../src/iconreplace";
import { patchElement } from "../src/store";
import { createImage, defaultsForTest } from "./helpers";

const replaced = { "logos:dbt": "logos:dbt-icon", "logos:airflow": "logos:airflow-icon" };

const asset = (id: string, key: string | undefined, width: number, height: number): Asset => ({
	id,
	mime: "image/svg+xml",
	data: `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${width} ${height}'/>`,
	width,
	height,
	...(key ? { source: { iconKey: key, packId: key.split(":")[0]!, license: "MIT" } } : {}),
});

const wordmark = asset("wordmark", "logos:dbt", 200, 100);
const symbol = asset("symbol", "logos:dbt-icon", 48, 48);
const winners = new Map([["logos:dbt-icon", symbol]]);

const image = (id: string, a: Asset, box: { x: number; y: number; w: number; h: number }): ImageElement => ({
	...createImage(a, box, defaultsForTest(), "dbt"),
	id,
});

function sceneOf(elements: ImageElement[], assets: Asset[]): Scene {
	return { ...createScene(), elements, assets: Object.fromEntries(assets.map((a) => [a.id, a])) };
}

/** What `Editor.replaceDroppedIcons` does to a scene once the replacements are loaded. */
function migrate(scene: Scene): Scene {
	const plan = planIconReplacements(scene, replaced, winners);
	if (!plan) return scene;
	return {
		...scene,
		elements: scene.elements.map((el) => {
			const patch = plan.patches.get(el.id);
			return patch ? patchElement(el, patch) : el;
		}),
		assets: { ...scene.assets, ...plan.assets },
	};
}

describe("replacing dropped icons", () => {
	test("a dbt wordmark becomes the dbt symbol: a square at the old box's height, centred on it", () => {
		const scene = sceneOf([image("a", wordmark, { x: 100, y: 40, w: 200, h: 100 })], [wordmark]);
		expect(neededIcons(scene, replaced)).toEqual(["logos:dbt-icon"]);
		const next = migrate(scene);
		const el = next.elements[0] as ImageElement;
		expect(el.assetId).toBe("symbol");
		expect(next.assets.symbol?.source?.iconKey).toBe("logos:dbt-icon");
		expect({ w: el.w, h: el.h }).toEqual({ w: 100, h: 100 });
		expect({ cx: el.x + el.w / 2, cy: el.y + el.h / 2 }).toEqual({ cx: 200, cy: 90 });
		expect(el.version).toBe(2);
		expect(el.label).toEqual({ text: "dbt" });
	});

	test("a tall replacement is limited by the box width and a wide one by its height, both keeping the centre", () => {
		const tall = asset("tall", "logos:dbt-icon", 50, 100);
		const scene = sceneOf([image("a", wordmark, { x: 0, y: 0, w: 60, h: 200 })], [wordmark]);
		const plan = planIconReplacements(scene, replaced, new Map([["logos:dbt-icon", tall]]));
		expect(plan?.patches.get("a")).toEqual({ assetId: "tall", x: 0, y: 40, w: 60, h: 120 });
	});

	test("a second run changes nothing", () => {
		const once = migrate(sceneOf([image("a", wordmark, { x: 100, y: 40, w: 200, h: 100 })], [wordmark]));
		expect(neededIcons(once, replaced)).toEqual([]);
		expect(planIconReplacements(once, replaced, winners)).toBeNull();
		expect(migrate(once)).toBe(once);
	});

	test("uploads, icons that are not dropped and unknown keys are untouched", () => {
		const upload = asset("upload", undefined, 300, 100);
		const kept = asset("kept", "logos:tableau-icon", 48, 48);
		const unknown = asset("unknown", "mystery:thing", 20, 20);
		const scene = sceneOf(
			[
				image("u", upload, { x: 0, y: 0, w: 300, h: 100 }),
				image("k", kept, { x: 10, y: 10, w: 48, h: 48 }),
				image("x", unknown, { x: 5, y: 5, w: 20, h: 20 }),
			],
			[upload, kept, unknown],
		);
		expect(neededIcons(scene, replaced)).toEqual([]);
		expect(planIconReplacements(scene, replaced, winners)).toBeNull();
	});

	test("only the dropped images of a mixed scene change", () => {
		const kept = asset("kept", "logos:tableau-icon", 48, 48);
		const scene = sceneOf(
			[image("a", wordmark, { x: 0, y: 0, w: 200, h: 100 }), image("k", kept, { x: 300, y: 0, w: 48, h: 48 })],
			[wordmark, kept],
		);
		const next = migrate(scene);
		expect(next.elements[1]).toBe(scene.elements[1]);
		expect((next.elements[0] as ImageElement).assetId).toBe("symbol");
	});

	test("a replacement already in the scene is reused instead of added again", () => {
		const present = asset("present", "logos:dbt-icon", 48, 48);
		const scene = sceneOf(
			[image("a", wordmark, { x: 0, y: 0, w: 200, h: 100 }), image("b", wordmark, { x: 0, y: 200, w: 100, h: 50 })],
			[wordmark, present],
		);
		const plan = planIconReplacements(scene, replaced, winners);
		expect(plan?.assets).toEqual({});
		expect([...(plan?.patches.values() ?? [])].map((p) => p.assetId)).toEqual(["present", "present"]);
	});

	test("images sharing one wordmark asset all move to one new asset", () => {
		const scene = sceneOf(
			[image("a", wordmark, { x: 0, y: 0, w: 200, h: 100 }), image("b", wordmark, { x: 0, y: 200, w: 100, h: 50 })],
			[wordmark],
		);
		const plan = planIconReplacements(scene, replaced, winners);
		expect(Object.keys(plan?.assets ?? {})).toEqual(["symbol"]);
		expect(plan?.patches.size).toBe(2);
	});

	test("an image whose replacement could not be loaded is left alone", () => {
		const scene = sceneOf([image("a", wordmark, { x: 0, y: 0, w: 200, h: 100 })], [wordmark]);
		expect(planIconReplacements(scene, replaced, new Map())).toBeNull();
	});

	test("keys that only look like Object prototype members are not replacements", () => {
		const odd = asset("odd", "constructor", 10, 10);
		expect(neededIcons(sceneOf([image("o", odd, { x: 0, y: 0, w: 10, h: 10 })], [odd]), replaced)).toEqual([]);
	});
});
