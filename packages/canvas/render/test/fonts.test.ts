import { afterAll, describe, expect, test } from "bun:test";
import {
	DEFAULT_STYLE,
	type Element,
	type FrameElement,
	type ShapeElement,
	type TableElement,
	type TextElement,
} from "@opal/canvas-model";
import type { StaticBackend } from "../src/backend";
import { StaticEngine } from "../src/engine";
import { ALL_FACES, LATIN_FACE, handFontFaces, handFontFacesFor } from "../src/fonts";
import type * as Fonts from "../src/fonts";

const LATIN_EXT = 2;
const DIACRITICS = 4;
const COMBINING = 8;

function base(id: string, style: Partial<Element["style"]> = {}) {
	return {
		id,
		x: 0,
		y: 0,
		w: 100,
		h: 60,
		angle: 0,
		style: { ...DEFAULT_STYLE, ...style },
		groupIds: [],
		locked: false,
		version: 1,
	};
}

const text = (id: string, value: string, style: Partial<Element["style"]> = {}): TextElement =>
	({ ...base(id, style), type: "text", text: value, autoSize: true }) as TextElement;
const shape = (id: string, label: string | undefined): ShapeElement =>
	({
		...base(id),
		type: "shape",
		shape: "rectangle",
		...(label === undefined ? {} : { label: { text: label } }),
	}) as ShapeElement;

describe("faces a text needs", () => {
	test("ordinary and Western European text needs the Latin face only", () => {
		expect(handFontFacesFor("")).toBe(LATIN_FACE);
		expect(handFontFacesFor("Load → warehouse (v2)\n")).toBe(LATIN_FACE);
		expect(handFontFacesFor("café über señor")).toBe(LATIN_FACE);
		expect(handFontFacesFor("Földvárszki")).toBe(LATIN_FACE);
	});

	test("Hungarian double acute, caron and combining accents each add their own face", () => {
		expect(handFontFacesFor("Győr hűtő Őrmező")).toBe(LATIN_FACE | LATIN_EXT);
		expect(handFontFacesFor("ˇ")).toBe(LATIN_FACE | DIACRITICS);
		expect(handFontFacesFor("e\u0301")).toBe(LATIN_FACE | COMBINING);
		expect(handFontFacesFor("ő ˇ e\u0301")).toBe(ALL_FACES);
	});

	test("an element needs the faces of the text it draws in the hand font, and none otherwise", () => {
		expect(handFontFaces(text("a", "ő"))).toBe(LATIN_FACE | LATIN_EXT);
		expect(handFontFaces(text("b", "ő", { fontFamily: "sans" }))).toBe(0);
		expect(handFontFaces(text("c", ""))).toBe(0);
		expect(handFontFaces(shape("d", "Árvíztűrő"))).toBe(LATIN_FACE | LATIN_EXT);
		expect(handFontFaces(shape("e", undefined))).toBe(0);
		expect(handFontFaces({ ...base("f"), type: "frame", name: "ő" } as FrameElement)).toBe(0);
		const table = {
			...base("g"),
			type: "table",
			name: "users",
			columns: [{ name: "id" }, { name: "nő", note: "ˇ" }],
		} as TableElement;
		expect(handFontFaces(table)).toBe(LATIN_FACE | LATIN_EXT | DIACRITICS);
	});
});

describe("static engine after fonts arrive", () => {
	const engine = new StaticEngine({
		name: "none",
		surface: undefined as never,
		draw() {},
		dispose() {},
	} satisfies StaticBackend);
	engine.apply({ upsert: [text("plain", "hello"), text("hungarian", "hűtő")], remove: [] });

	test("faces no element draws with leave the caches alone", () => {
		expect(engine.fontsChanged(DIACRITICS | COMBINING)).toBe(false);
	});

	test("faces an element draws with invalidate them", () => {
		expect(engine.fontsChanged(LATIN_FACE)).toBe(true);
		expect(engine.fontsChanged(LATIN_EXT)).toBe(true);
	});

	test("a frame reports how often the font arrived for text it draws before it", () => {
		const counted = new StaticEngine({
			name: "none",
			surface: undefined as never,
			draw() {},
			dispose() {},
		} satisfies StaticBackend);
		counted.apply({ upsert: [text("plain", "hello")], remove: [] });
		const req = { rev: 1, viewport: { x: 0, y: 0, zoom: 1 }, width: 100, height: 100, dpr: 1, live: [] };
		expect(counted.render(req).fonts).toBe(0);
		expect(counted.fontsChanged(DIACRITICS)).toBe(false);
		expect(counted.fontsChanged(LATIN_FACE)).toBe(true);
		expect(counted.fonts).toBe(1);
		expect(counted.render(req).fonts).toBe(1);
	});
});

// A module instance of its own (the query string makes the specifier distinct): what it loads must not count as
// loaded for the other test files, which share this process. A static import cannot name that second instance, and
// the specifier is built at run time because TypeScript cannot resolve a query string.
const freshSpecifier = ["../src/fonts.ts", "staged-loading"].join("?");
const fonts = (await import(freshSpecifier)) as typeof Fonts;
const { embeddedFontCss, isHandFontLoaded, loadHandFont, onHandFontLoaded } = fonts;

describe("loading the faces", () => {
	const real = {
		fetch: globalThis.fetch,
		FontFace: Reflect.get(globalThis, "FontFace"),
		FontFaceSet: Reflect.get(globalThis, "FontFaceSet"),
		fonts: Reflect.get(globalThis, "fonts"),
	};
	const fetched: string[] = [];
	let failing = false;

	class FakeFontFaceSet {
		readonly added: string[] = [];
		add(face: { unicodeRange: string }): void {
			this.added.push(face.unicodeRange);
		}
	}
	class FakeFontFace {
		readonly unicodeRange: string;
		constructor(_family: string, _data: ArrayBuffer, descriptors: { unicodeRange: string }) {
			this.unicodeRange = descriptors.unicodeRange;
		}
		load(): Promise<this> {
			return Promise.resolve(this);
		}
	}
	const fontSet = new FakeFontFaceSet();
	Reflect.set(globalThis, "FontFaceSet", FakeFontFaceSet);
	Reflect.set(globalThis, "FontFace", FakeFontFace);
	Reflect.set(globalThis, "fonts", fontSet);
	Reflect.set(globalThis, "fetch", async (url: URL) => {
		fetched.push(url.pathname.split("/").pop() ?? "");
		if (failing) throw new Error("offline");
		return new Response(new Uint8Array([1, 2, 3, 4]));
	});

	afterAll(() => {
		Reflect.set(globalThis, "fetch", real.fetch);
		for (const key of ["FontFace", "FontFaceSet", "fonts"] as const) {
			if (real[key] === undefined) Reflect.deleteProperty(globalThis, key);
			else Reflect.set(globalThis, key, real[key]);
		}
	});

	const arrivals: number[] = [];
	onHandFontLoaded((faces) => arrivals.push(faces));

	test("a failed download leaves the fallback in place and a later call retries", async () => {
		failing = true;
		await loadHandFont(LATIN_FACE);
		expect(isHandFontLoaded(LATIN_FACE)).toBe(false);
		expect(arrivals).toEqual([]);
		failing = false;
		fetched.length = 0;
		await loadHandFont(LATIN_FACE);
		expect(isHandFontLoaded(LATIN_FACE)).toBe(true);
		expect(fetched).toEqual(["excalifont-latin.woff2"]);
		expect(arrivals).toEqual([LATIN_FACE]);
	});

	test("only the faces asked for are fetched, each once, and the Latin face always comes along", async () => {
		fetched.length = 0;
		await loadHandFont(LATIN_EXT);
		await loadHandFont(handFontFacesFor("hűtő"));
		expect(fetched).toEqual(["excalifont-latin-ext.woff2"]);
		expect(isHandFontLoaded(LATIN_FACE | LATIN_EXT)).toBe(true);
		expect(isHandFontLoaded()).toBe(false);
		expect(arrivals).toEqual([LATIN_FACE, LATIN_EXT]);
		expect(() => embeddedFontCss()).toThrow(/loadHandFont/);
	});

	test("concurrent callers share a download and are told once; asking for everything fetches the rest", async () => {
		fetched.length = 0;
		await Promise.all([loadHandFont(), loadHandFont(DIACRITICS), loadHandFont(COMBINING)]);
		expect(fetched.sort()).toEqual(["excalifont-combining.woff2", "excalifont-diacritics.woff2"]);
		expect(arrivals).toEqual([LATIN_FACE, LATIN_EXT, DIACRITICS | COMBINING]);
		expect(isHandFontLoaded()).toBe(true);
		const css = embeddedFontCss();
		expect(css.match(/@font-face/g)).toHaveLength(4);
		expect(css).toContain("unicode-range:U+300-301,U+303");
		expect(fontSet.added).toHaveLength(4);
	});
});
