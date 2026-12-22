import { fetchAsset } from "@opal/dom/assets";
import type { Element, Scene } from "@opal/canvas-model";
import { HAND_FAMILY, resetTextMetrics } from "./text";
import { fontUrls } from "#font-urls";
import { inlineBytes } from "./dataUrl";

/**
 * Self-hosted hand-drawn font: Excalifont (SIL OFL 1.1, see fonts/OFL.txt), already split by
 * Excalidraw into Latin, Latin-ext and diacritic subsets. Nothing is fetched until a scene
 * actually uses the "hand" family, and then only the faces whose unicode-range covers a character
 * of its text (`handFontFaces`): the Latin face for ordinary text, the others as soon as an
 * element needs a letter they hold, so drawing never waits for faces that no text uses.
 */

interface FaceSource {
	url: URL | string;
	range: string;
}

const FACES: readonly FaceSource[] = [
	{
		url: fontUrls.latin,
		range:
			"U+20-7e,U+a0-a3,U+a5-a6,U+a8-ab,U+ad-b1,U+b4,U+b6-b8,U+ba-ff,U+131,U+152-153,U+2bc,U+2c6,U+2da,U+2dc,U+304,U+308,U+2013-2014,U+2018-201a,U+201c-201e,U+2020,U+2022,U+2024-2026,U+2030,U+2039-203a,U+20ac,U+2122,U+2212",
	},
	{
		url: fontUrls.extended,
		range:
			"U+100-130,U+132-137,U+139-149,U+14c-151,U+154-17e,U+192,U+1fc-1ff,U+218-21b,U+237,U+1e80-1e85,U+1ef2-1ef3,U+2113",
	},
	{
		url: fontUrls.diacritics,
		range: "U+2c7,U+2d8-2d9,U+2db,U+2dd,U+302,U+306-307,U+30a-30c,U+326-328,U+212e,U+2211,U+fb01-fb02",
	},
	{
		url: fontUrls.combining,
		range: "U+300-301,U+303",
	},
];

/** Faces are named by bit: bit `i` stands for `FACES[i]`. The Latin face covers ASCII and Western European letters, so every text needs it. */
export const LATIN_FACE = 1;
export const ALL_FACES = (1 << FACES.length) - 1;

/** The unicode-range of each face as [first, last] code points. */
const RANGES: readonly (readonly [number, number][])[] = FACES.map((f) =>
	f.range.split(",").map((part) => {
		const [first = "", last = first] = part.slice(2).split("-");
		return [Number.parseInt(first, 16), Number.parseInt(last, 16)] as [number, number];
	}),
);

const faceBytes: (ArrayBuffer | undefined)[] = [];
const loadingFaces = new Map<number, Promise<void>>();
let loadedFaces = 0;
/** Faces registered since listeners were last told. */
let announce = 0;
const listeners = new Set<(faces: number) => void>();

/** True when every face in `faces` (default: all of them) is registered. */
export function isHandFontLoaded(faces = ALL_FACES): boolean {
	return (loadedFaces & faces) === faces;
}

/** Subscribe to "hand font faces became available" (the mask names them) so cached layouts and rasters can be rebuilt. */
export function onHandFontLoaded(cb: (faces: number) => void): () => void {
	listeners.add(cb);
	return () => listeners.delete(cb);
}

/**
 * The FontFaceSet of the current realm: `document.fonts` on the main thread, `self.fonts` in a worker. Always the main
 * window's document, even while a popout is active: `loadedFaces` is module-wide, so every face has to land in the
 * same set, the one `OffscreenCanvas` text measuring uses.
 */
function fontSetOf(): FontFaceSet | null {
	if (typeof window !== "undefined" && window.document) return window.document.fonts;
	const workerFonts: unknown = Reflect.get(self, "fonts");
	return typeof FontFaceSet !== "undefined" && workerFonts instanceof FontFaceSet ? workerFonts : null;
}

/** Fetch and register one face; concurrent callers share the download. A failure leaves the system fallback and lets a later call retry. */
function loadFace(index: number, fontSet: FontFaceSet): Promise<void> {
	let load = loadingFaces.get(index);
	if (!load) {
		const source = FACES[index]!;
		load = (async () => {
			try {
				const url = String(source.url);
				const bytes = url.startsWith("data:") ? inlineBytes(url) : await (await fetchAsset(source.url)).arrayBuffer();
				const face = new FontFace(HAND_FAMILY, bytes.slice(0), { unicodeRange: source.range });
				await face.load();
				fontSet.add(face);
				faceBytes[index] = bytes;
				loadedFaces |= 1 << index;
				announce |= 1 << index;
			} catch {
				loadingFaces.delete(index);
			}
		})();
		loadingFaces.set(index, load);
	}
	return load;
}

/**
 * Fetch and register the hand font faces in `faces` (default: all) and the Latin face. Safe to call repeatedly and from
 * a worker; resolves once those faces are registered and listeners have been told. Failures resolve quietly after
 * leaving the system fallback in place.
 */
export async function loadHandFont(faces = ALL_FACES): Promise<void> {
	const fontSet = fontSetOf();
	if (!fontSet || typeof FontFace === "undefined") return;
	const wanted = faces | LATIN_FACE;
	const loads: Promise<void>[] = [];
	for (let i = 0; i < FACES.length; i++)
		if (wanted & (1 << i) && !(loadedFaces & (1 << i))) loads.push(loadFace(i, fontSet));
	if (loads.length === 0) return;
	await Promise.all(loads);
	const arrived = announce;
	if (arrived === 0) return;
	announce = 0;
	resetTextMetrics();
	for (const cb of listeners) cb(arrived);
}

/** True when the element draws text in the hand font. */
export function elementUsesHandFont(el: Element): boolean {
	if (el.style.fontFamily !== "hand") return false;
	switch (el.type) {
		case "text":
			return el.text !== "";
		case "table":
			return true;
		case "frame":
		case "freedraw":
			return false;
		default:
			return !!el.label?.text;
	}
}

/** True when any element of the scene draws with the hand font. */
export function sceneUsesHandFont(scene: Scene): boolean {
	return scene.elements.some(elementUsesHandFont);
}

/** The faces needed to draw `text`: the Latin face always, another one when `text` has a character in its unicode-range. */
export function handFontFacesFor(text: string): number {
	let faces = LATIN_FACE;
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (code < 0x7f) continue;
		for (let i = 1; i < RANGES.length; i++) {
			if (!(faces & (1 << i)) && RANGES[i]!.some(([first, last]) => code >= first && code <= last)) faces |= 1 << i;
		}
		if (faces === ALL_FACES) break;
	}
	return faces;
}

/** The faces `el`'s hand-font text needs; 0 when it draws no text in the hand font. */
export function handFontFaces(el: Element): number {
	if (!elementUsesHandFont(el)) return 0;
	switch (el.type) {
		case "text":
			return handFontFacesFor(el.text);
		case "table":
			return handFontFacesFor(
				[el.name, el.schema, ...el.columns.flatMap((c) => [c.name, c.dataType, c.note])].join(" "),
			);
		case "frame":
		case "freedraw":
			return 0;
		default:
			return handFontFacesFor(el.label?.text ?? "");
	}
}

/**
 * `@font-face` rules with the font inlined as base64, for self-contained SVG export. Requires
 * every face to have been loaded with `loadHandFont()` first.
 */
export function embeddedFontCss(): string {
	if (!isHandFontLoaded())
		throw new Error("embeddedFontCss: await loadHandFont() before exporting with embedded fonts");
	return FACES.map((face, i) => {
		let bin = "";
		const bytes = new Uint8Array(faceBytes[i]!);
		for (let at = 0; at < bytes.length; at += 0x8000) bin += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
		return `@font-face{font-family:"${HAND_FAMILY}";src:url(data:font/woff2;base64,${btoa(bin)}) format("woff2");unicode-range:${face.range}}`;
	}).join("");
}
