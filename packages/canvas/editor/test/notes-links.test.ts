import { describe, expect, test } from "bun:test";
import { createScene, type Asset, type ShapeElement } from "@opal/canvas-model";
import { CLIPBOARD_TYPE, parseClipboard } from "../src/clipboard";
import { History } from "../src/history";
import { NOTE_COLORS, NOTE_SIZE, isNote } from "../src/notes";
import { createNote } from "../src/ops";
import { Store, defaultDefaults } from "../src/store";

describe("sticky notes", () => {
	test("a new note is a clean, solid paper square in the current note colour", () => {
		const d = { ...defaultDefaults(), noteColor: NOTE_COLORS[3].fill };
		const n = createNote({ x: 0, y: 0, w: NOTE_SIZE, h: NOTE_SIZE }, d);
		expect(isNote(n)).toBe(true);
		expect(n.style).toMatchObject({
			fill: NOTE_COLORS[3].fill,
			stroke: NOTE_COLORS[3].stroke,
			fillStyle: "solid",
			roughness: 0,
		});
	});

	test("a colour outside the palette falls back to yellow instead of leaking into notes", () => {
		const n = createNote({ x: 0, y: 0, w: 100, h: 100 }, { ...defaultDefaults(), noteColor: "#123456" });
		expect(n.style.fill).toBe(NOTE_COLORS[0].fill);
	});

	test("the user's general defaults do not recolour a note", () => {
		const d = defaultDefaults();
		const n = createNote(
			{ x: 0, y: 0, w: 100, h: 100 },
			{ ...d, style: { ...d.style, fill: "#ff0000", stroke: "#00ff00" } },
		);
		expect(n.style.fill).toBe(NOTE_COLORS[0].fill);
	});
});

describe("pasted links and image references", () => {
	const shape = (link?: string): ShapeElement => ({
		id: "s1",
		type: "shape",
		shape: "rectangle",
		x: 0,
		y: 0,
		w: 10,
		h: 10,
		angle: 0,
		style: defaultDefaults().style,
		groupIds: [],
		locked: false,
		version: 1,
		...(link === undefined ? {} : { link }),
	});
	const payload = (elements: unknown[], assets: Record<string, unknown> = {}) =>
		JSON.stringify({ type: CLIPBOARD_TYPE, version: 1, elements, assets });

	test("a pasted javascript: link is dropped, safe links stay", () => {
		const parsed = parseClipboard(
			payload([shape("javascript:alert(1)"), { ...shape("https://ok.example"), id: "s2" }]),
		);
		expect(parsed?.elements[0]?.link).toBeUndefined();
		expect(parsed?.elements[1]?.link).toBe("https://ok.example");
	});

	test("assets stored on the server paste as references, junk assets are dropped", () => {
		const ref: Asset = {
			id: "a1",
			mime: "image/png",
			src: `/api/boards/AAAAAAAAAAAAAAAA/assets/${"a".repeat(64)}`,
			hash: "a".repeat(64),
			width: 4000,
			height: 3000,
		};
		const parsed = parseClipboard(
			payload([shape()], { a1: ref, a2: { id: "a2", mime: "image/png", width: 1, height: 1 } }),
		);
		expect(Object.keys(parsed?.assets ?? {})).toEqual(["a1"]);
		expect(parsed?.assets.a1?.data).toBeUndefined();
	});
});

describe("History.replaceAsset", () => {
	const inline: Asset = {
		id: "a1",
		mime: "image/png",
		data: `data:image/png;base64,${"A".repeat(1000)}`,
		hash: "b".repeat(64),
		width: 4,
		height: 3,
	};
	const uploaded: Asset = {
		id: "a1",
		mime: "image/png",
		src: `/api/boards/AAAAAAAAAAAAAAAA/assets/${"b".repeat(64)}`,
		hash: "b".repeat(64),
		width: 4,
		height: 3,
	};

	test("undo and redo restore the uploaded copy, never the inline data again", () => {
		const store = new Store(createScene());
		const history = new History(store);
		history.transact("Insert image", () => store.setElements([], { a1: inline }));
		history.transact("Other", () => store.setElements([], { a1: inline, a2: { ...inline, id: "a2" } }));

		history.replaceAsset(uploaded);
		store.setAssets({ ...store.scene.assets, a1: uploaded });

		history.undo();
		expect(store.scene.assets.a1).toEqual(uploaded);
		expect(store.scene.assets.a2).toBeUndefined();
		history.undo();
		history.redo();
		history.redo();
		expect(store.scene.assets.a1).toEqual(uploaded);
		expect(store.scene.assets.a2?.data).toBe(inline.data);
		expect(history.canUndo).toBe(true);
	});

	test("replacing an asset adds no undo step", () => {
		const store = new Store(createScene());
		const history = new History(store);
		history.transact("Insert image", () => store.setElements([], { a1: inline }));
		const before = history.size;
		history.replaceAsset(uploaded);
		expect(history.size).toBe(before);
	});
});
