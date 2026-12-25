import { describe, expect, test } from "bun:test";
import type { ConnectorElement, Scene, ShapeElement } from "@opal/canvas-model";
import {
	decodeEnvelope,
	encodeEnvelope,
	fromExcalidraw,
	fromExcalidrawLibrary,
	importAny,
	toExcalidraw,
	toExcalidrawClipboard,
	toExcalidrawLibrary,
} from "../src";
import type { ExcalidrawElement } from "../src/excalidraw/types";
import { ALL_HEADS, ALL_SHAPES, bounds, byId, connector, fixture, richScene, shape } from "./helpers";

const parse = (scene: Scene): { elements: ExcalidrawElement[] } & Record<string, unknown> =>
	JSON.parse(JSON.stringify(toExcalidraw(scene)));

describe("excalidraw export", () => {
	test("writes the documented file envelope", () => {
		const file = parse(richScene());
		expect(file.type).toBe("excalidraw");
		expect(file.version).toBe(2);
		expect(typeof file.source).toBe("string");
		expect(file.appState).toMatchObject({ viewBackgroundColor: "#f8f9fa", gridSize: 20 });
		expect(file.files).toHaveProperty("a-1");
	});

	test("emits strictly ascending fractional indices and unique ids", () => {
		const { elements } = parse(richScene());
		const indices = elements.map((e) => e.index as string);
		expect(new Set(elements.map((e) => e.id)).size).toBe(elements.length);
		for (let i = 1; i < indices.length; i++) expect(indices[i]! > indices[i - 1]!).toBe(true);
	});

	test("maps arrowheads onto Excalidraw names and legacy crow's feet to cardinalities", () => {
		const { elements } = parse(richScene());
		const heads = new Map(elements.filter((e) => e.type === "arrow").map((e) => [e.id, e]));
		expect(heads.get("c-arrow")!.endArrowhead).toBe("arrow");
		expect(heads.get("c-triangle")!.endArrowhead).toBe("triangle");
		expect(heads.get("c-triangle-outline")!.endArrowhead).toBe("triangle_outline");
		expect(heads.get("c-zero-or-many")!.endArrowhead).toBe("cardinality_zero_or_many");
		expect(heads.get("c-one-or-many")!.endArrowhead).toBe("crowfoot_one_or_many");
		expect(elements.find((e) => e.id === "c-none")!.type).toBe("line");
	});

	test("uses real text elements bound to containers for labels", () => {
		const { elements } = parse(richScene());
		const rect = elements.find((e) => e.id === "s-rectangle")!;
		const label = elements.find((e) => e.type === "text" && e.containerId === "s-rectangle")!;
		expect(rect.boundElements).toContainEqual({ type: "text", id: label.id });
		expect(label.originalText).toBe("rectangle label");
		expect(label.textAlign).toBe("center");
	});

	test("binds arrows both ways", () => {
		const { elements } = parse(richScene());
		const arrow = elements.find((e) => e.id === "c-elbow")!;
		const rect = elements.find((e) => e.id === "s-rectangle")!;
		expect(arrow.startBinding?.elementId).toBe("s-rectangle");
		expect(arrow.endBinding?.elementId).toBe("s-ellipse");
		expect(rect.boundElements).toContainEqual({ type: "arrow", id: "c-elbow" });
		expect(arrow.elbowed).toBe(true);
	});

	test("clipboard payload carries elements and files", () => {
		const clip = JSON.parse(JSON.stringify(toExcalidrawClipboard(richScene())));
		expect(clip.type).toBe("excalidraw/clipboard");
		expect(clip.elements.length).toBeGreaterThan(30);
		expect(clip.files["a-1"].mimeType).toBe("image/svg+xml");
	});
});

describe("excalidraw round trip", () => {
	test("exact: Mewdraw -> Excalidraw JSON -> Mewdraw is identical", () => {
		const scene = richScene();
		const back = fromExcalidraw(JSON.stringify(toExcalidraw(scene)));
		expect(back.settings).toEqual(scene.settings);
		expect(back.assets).toEqual(scene.assets);
		expect(back.elements).toEqual(scene.elements);
	});

	test("exact across every shape kind and arrowhead individually", () => {
		for (const kind of ALL_SHAPES) {
			const scene = richScene();
			scene.elements = [shape("x", kind, 10, 20, { angle: 0.2, label: { text: "a\nb" } })];
			expect(fromExcalidraw(JSON.stringify(toExcalidraw(scene))).elements).toEqual(scene.elements);
		}
		for (const head of ALL_HEADS) {
			const scene = richScene();
			scene.elements = [
				connector(
					"x",
					[
						[0, 0],
						[100, 40],
					],
					{ startHead: head, endHead: head },
				),
			];
			expect(fromExcalidraw(JSON.stringify(toExcalidraw(scene))).elements).toEqual(scene.elements);
		}
	});

	test("without embedded originals, geometry, text and style survive the field conversion", () => {
		const scene = richScene();
		const back = fromExcalidraw(JSON.stringify(toExcalidraw(scene, { exact: false })));
		const mine = byId(back);
		for (const el of scene.elements) {
			if (el.type === "frame" || el.type === "table") continue;
			const got = mine.get(el.id);
			expect(got, el.id).toBeDefined();
			expect(got!.type).toBe(el.type);
			const [x, y, w, h] = bounds(el);
			const [gx, gy, gw, gh] = bounds(got!);
			expect(Math.abs(gx - x), `${el.id} x`).toBeLessThanOrEqual(2);
			expect(Math.abs(gy - y), `${el.id} y`).toBeLessThanOrEqual(2);
			// Text boxes are re-measured by the exporter, so only their position is comparable.
			if (el.type === "text") continue;
			expect(Math.abs(gw - w), `${el.id} w`).toBeLessThanOrEqual(2);
			expect(Math.abs(gh - h), `${el.id} h`).toBeLessThanOrEqual(2);
		}
		const rect = mine.get("s-rectangle") as ShapeElement;
		expect(rect.shape).toBe("rectangle");
		expect(rect.label?.text).toBe("rectangle label");
		expect(rect.style.fill).toBe("#ffec99");
		const arrow = mine.get("c-elbow") as ConnectorElement;
		expect(arrow.routing).toBe("elbow");
		expect(arrow.start?.elementId).toBe("s-rectangle");
		expect(arrow.label?.text).toBe("elbow");
	});

	test("editing an exported element in Excalidraw wins over the stored original", () => {
		const scene = richScene();
		const file = parse(scene);
		const rect = file.elements.find((e) => e.id === "s-rectangle")!;
		rect.x = (rect.x as number) + 500;
		rect.backgroundColor = "#b2f2bb";
		const back = byId(fromExcalidraw(JSON.stringify(file)));
		const moved = back.get("s-rectangle") as ShapeElement;
		expect(moved.x).toBe(500);
		expect(moved.style.fill).toBe("#b2f2bb");
		expect(moved.label?.text).toBe("rectangle label");
		// Untouched siblings stay verbatim.
		expect(back.get("s-ellipse")).toEqual(byId(scene).get("s-ellipse"));
	});

	test("deleting an element in Excalidraw (container and bound text flagged isDeleted) removes both", () => {
		const file = parse(richScene());
		for (const e of file.elements) if (e.id === "s-rectangle" || e.containerId === "s-rectangle") e.isDeleted = true;
		const back = fromExcalidraw(JSON.stringify(file));
		expect(back.elements.some((e) => e.id === "s-rectangle")).toBe(false);
		expect(back.elements.some((e) => e.type === "text" && e.text === "rectangle label")).toBe(false);
	});

	test("a bound text whose container vanished from the file becomes a free text element", () => {
		const file = parse(richScene());
		file.elements = file.elements.filter((e) => e.id !== "s-rectangle");
		const back = fromExcalidraw(JSON.stringify(file));
		expect(back.elements.some((e) => e.type === "text" && e.text === "rectangle label")).toBe(true);
	});

	test("clipboard JSON imports as a scene", () => {
		const scene = richScene();
		const back = fromExcalidraw(JSON.stringify(toExcalidrawClipboard(scene)));
		expect(back.elements).toEqual(scene.elements);
		expect(back.assets).toEqual(scene.assets);
	});
});

describe("excalidraw native files", () => {
	const native = {
		type: "excalidraw",
		version: 2,
		source: "https://excalidraw.com",
		appState: { viewBackgroundColor: "#ffffff" },
		files: {},
		elements: [
			{
				id: "r1",
				type: "rectangle",
				x: 10,
				y: 20,
				width: 200,
				height: 100,
				angle: 0,
				strokeColor: "#1e1e1e",
				backgroundColor: "#a5d8ff",
				fillStyle: "hachure",
				strokeWidth: 2,
				strokeStyle: "solid",
				roughness: 1,
				opacity: 100,
				groupIds: [],
				frameId: null,
				roundness: { type: 3 },
				seed: 1,
				version: 3,
				versionNonce: 2,
				index: "a0",
				isDeleted: false,
				boundElements: [
					{ type: "text", id: "t1" },
					{ type: "arrow", id: "a1" },
				],
				updated: 1,
				link: null,
				locked: false,
			},
			{
				id: "t1",
				type: "text",
				x: 40,
				y: 55,
				width: 80,
				height: 25,
				angle: 0,
				strokeColor: "#1e1e1e",
				backgroundColor: "transparent",
				fillStyle: "solid",
				strokeWidth: 2,
				strokeStyle: "solid",
				roughness: 1,
				opacity: 100,
				groupIds: [],
				frameId: null,
				roundness: null,
				seed: 3,
				version: 1,
				versionNonce: 4,
				index: "a1",
				isDeleted: false,
				boundElements: null,
				updated: 1,
				link: null,
				locked: false,
				text: "Native",
				fontSize: 20,
				fontFamily: 5,
				textAlign: "center",
				verticalAlign: "middle",
				containerId: "r1",
				originalText: "Native",
				autoResize: true,
				lineHeight: 1.25,
			},
			{
				id: "e1",
				type: "ellipse",
				x: 400,
				y: 20,
				width: 100,
				height: 100,
				angle: 0,
				strokeColor: "#e03131",
				backgroundColor: "transparent",
				fillStyle: "solid",
				strokeWidth: 4,
				strokeStyle: "dashed",
				roughness: 0,
				opacity: 60,
				groupIds: ["g"],
				frameId: null,
				roundness: null,
				seed: 5,
				version: 1,
				versionNonce: 6,
				index: "a2",
				isDeleted: false,
				boundElements: [{ type: "arrow", id: "a1" }],
				updated: 1,
				link: null,
				locked: false,
			},
			{
				id: "a1",
				type: "arrow",
				x: 210,
				y: 70,
				width: 190,
				height: 0,
				angle: 0,
				strokeColor: "#1e1e1e",
				backgroundColor: "transparent",
				fillStyle: "solid",
				strokeWidth: 2,
				strokeStyle: "solid",
				roughness: 1,
				opacity: 100,
				groupIds: [],
				frameId: null,
				roundness: { type: 2 },
				seed: 7,
				version: 1,
				versionNonce: 8,
				index: "a3",
				isDeleted: false,
				boundElements: null,
				updated: 1,
				link: null,
				locked: false,
				points: [
					[0, 0],
					[190, 0],
				],
				lastCommittedPoint: null,
				startBinding: { elementId: "r1", fixedPoint: [1, 0.5], mode: "orbit" },
				endBinding: { elementId: "e1", fixedPoint: [0, 0.5], mode: "orbit" },
				startArrowhead: null,
				endArrowhead: "arrow",
				elbowed: false,
			},
			{
				id: "gone",
				type: "diamond",
				x: 0,
				y: 0,
				width: 10,
				height: 10,
				angle: 0,
				strokeColor: "#000",
				backgroundColor: "transparent",
				fillStyle: "solid",
				strokeWidth: 1,
				strokeStyle: "solid",
				roughness: 1,
				opacity: 100,
				groupIds: [],
				frameId: null,
				roundness: null,
				seed: 9,
				version: 1,
				versionNonce: 10,
				index: "a4",
				isDeleted: true,
				boundElements: null,
				updated: 1,
				link: null,
				locked: false,
			},
		],
	};

	test("imports shapes, bound text, bindings, styles and skips deleted elements", () => {
		const scene = fromExcalidraw(JSON.stringify(native));
		const els = byId(scene);
		expect(els.has("gone")).toBe(false);
		expect(els.has("t1")).toBe(false);
		const rect = els.get("r1") as ShapeElement;
		expect(rect).toMatchObject({ type: "shape", shape: "rectangle", x: 10, y: 20, w: 200, h: 100 });
		expect(rect.label?.text).toBe("Native");
		expect(rect.style).toMatchObject({ fill: "#a5d8ff", fillStyle: "hachure", fontFamily: "hand", opacity: 1 });
		expect(rect.style.radius).toBeGreaterThan(0);
		const ell = els.get("e1") as ShapeElement;
		expect(ell.style).toMatchObject({
			stroke: "#e03131",
			strokeWidth: 4,
			strokeStyle: "dashed",
			roughness: 0,
			opacity: 0.6,
		});
		expect(ell.groupIds).toEqual(["g"]);
		const arrow = els.get("a1") as ConnectorElement;
		expect(arrow.start).toMatchObject({ elementId: "r1", anchor: [1, 0.5] });
		expect(arrow.end).toMatchObject({ elementId: "e1", anchor: [0, 0.5] });
		expect(arrow.endHead).toBe("arrow");
		expect(arrow.startHead).toBe("none");
	});

	test("importAny accepts the same file and a legacy missing endArrowhead means an arrow", async () => {
		const legacy = structuredClone(native);
		const a = legacy.elements.find((e) => e.id === "a1") as Record<string, unknown>; // heterogeneous literal union; only keys are touched
		delete a.endArrowhead;
		delete a.startArrowhead;
		const scene = await importAny(JSON.stringify(legacy));
		expect((byId(scene).get("a1") as ConnectorElement).endHead).toBe("arrow");
	});

	test("reads legacy bindings that carry focus and gap", () => {
		const legacy = structuredClone(native);
		const a = legacy.elements.find((e) => e.id === "a1") as Record<string, unknown>;
		a.startBinding = { elementId: "r1", focus: 0, gap: 6 };
		a.endBinding = { elementId: "e1", focus: 0, gap: 6 };
		const arrow = byId(fromExcalidraw(JSON.stringify(legacy))).get("a1") as ConnectorElement;
		expect(arrow.start?.elementId).toBe("r1");
		expect(arrow.start?.gap).toBe(6);
	});

	test("rejects documents that are not Excalidraw", () => {
		expect(() => fromExcalidraw("{}")).toThrow();
		expect(() => fromExcalidraw("not json")).toThrow();
	});
});

describe("excalidraw library", () => {
	test("reads the upstream v1 fixture", async () => {
		const lib = fromExcalidrawLibrary((await fixture("fixture_library.excalidrawlib")).toString("utf8"));
		expect(lib.items.length).toBeGreaterThan(0);
		for (const item of lib.items) expect(item.elements.length).toBeGreaterThan(0);
	});

	test("round-trips items with names", () => {
		const a = richScene();
		a.elements = a.elements.slice(0, 3);
		const b = richScene();
		b.elements = b.elements.slice(3, 5);
		const file = JSON.parse(JSON.stringify(toExcalidrawLibrary([a, b], ["first", "second"])));
		expect(file.type).toBe("excalidrawlib");
		expect(file.version).toBe(2);
		expect(file.libraryItems).toHaveLength(2);
		expect(file.libraryItems[0].name).toBe("first");
		const back = fromExcalidrawLibrary(file);
		expect(back.itemNames).toEqual(["first", "second"]);
		expect(back.items.map((s) => s.elements)).toEqual([a.elements, b.elements]);
	});
});

/**
 * Element arrays captured from the real excalidraw.com (WebKit, 2026-11-21) after pasting this package's clipboard
 * export (`toExcalidrawClipboard(richScene())`); the app assigns new element and group ids on paste. The "moved"
 * capture is the same content after Select All + Shift+Arrow (+15, +10). Images are absent because the app keeps
 * image bytes in IndexedDB, not in the element list.
 */
const pastedCapture = await fixture("excalidraw-app-pasted.elements.json");
const movedCapture = await fixture("excalidraw-app-moved.elements.json");

describe("elements saved by the real Excalidraw app", () => {
	const load = (capture: Buffer) =>
		fromExcalidraw(
			JSON.stringify({
				type: "excalidraw",
				version: 2,
				source: "https://excalidraw.com",
				appState: {},
				files: {},
				elements: JSON.parse(capture.toString("utf8")),
			}),
		);
	const pasted = load(pastedCapture);
	const moved = load(movedCapture);
	const original = richScene();

	test("pasted content (regenerated ids) restores polygons, tables and labels as single elements", () => {
		const count = (els: { type: string }[]) =>
			els.reduce<Record<string, number>>((a, e) => ({ ...a, [e.type]: (a[e.type] ?? 0) + 1 }), {});
		const expected = count(original.elements.filter((e) => e.type !== "image"));
		expect(count(pasted.elements)).toEqual(expected);
		const labels = pasted.elements.flatMap((e) => (e.type === "shape" ? [e.label?.text] : []));
		for (const kind of ALL_SHAPES) expect(labels).toContain(`${kind} label`);
		const tables = pasted.elements.filter((e) => e.type === "table");
		expect(tables.map((t) => t.columns.map((c) => c.name))).toEqual([["id", "customer_id", "total"], ["id"]]);
		const kinds = pasted.elements.flatMap((e) => (e.type === "shape" ? [e.shape] : []));
		for (const kind of ALL_SHAPES) expect(kinds).toContain(kind);
	});

	test("pasted connectors keep their bindings to the pasted (new) ids", () => {
		const ids = new Set(pasted.elements.map((e) => e.id));
		const bound = pasted.elements.filter((e): e is ConnectorElement => e.type === "connector" && !!(e.start || e.end));
		expect(bound.length).toBeGreaterThanOrEqual(2);
		for (const c of bound) for (const b of [c.start, c.end]) if (b) expect(ids.has(b.elementId)).toBe(true);
	});

	test("moving everything in Excalidraw moves every imported element by the same offset", () => {
		expect(moved.elements.map((e) => e.id)).toEqual(pasted.elements.map((e) => e.id));
		for (const [i, el] of moved.elements.entries()) {
			const before = pasted.elements[i]!;
			const a = bounds(before);
			const b = bounds(el);
			// Locked elements (the hexagon fixture) do not follow a Select All move.
			expect([b[0] - a[0], b[1] - a[1]], `${el.type} ${el.id}`).toEqual(el.locked ? [0, 0] : [15, 10]);
		}
	});
});

describe("envelope codec", () => {
	test("encode and decode are inverse and use the documented header", () => {
		const json = JSON.stringify({ a: "é€😀".repeat(50) });
		const env = encodeEnvelope(json);
		expect(JSON.parse(env)).toMatchObject({ version: "1", encoding: "bstring", compressed: true });
		expect(decodeEnvelope(env)).toBe(json);
	});

	test("an unwrapped Excalidraw scene passes through decode", () => {
		expect(decodeEnvelope('{"type":"excalidraw","elements":[]}')).toBe('{"type":"excalidraw","elements":[]}');
	});
});
