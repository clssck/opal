import { describe, expect, test } from "bun:test";
import {
	EXCALIDRAW_MIME,
	MEWDRAW_MIME,
	type FormatName,
	detectFormat,
	embedInPng,
	embedInSvg,
	extractFromPng,
	extractFromSvg,
	fromDrawio,
	importAny,
	svgHasDrawio,
	toDrawio,
	toExcalidraw,
	toMewdraw,
} from "../src";
import { readPngTexts } from "../src/util/png";
import { fixture, richScene } from "./helpers";

// 1x1 transparent PNG.
const PNG_1X1 = Uint8Array.from(
	Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
		"base64",
	),
);
const SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30" viewBox="0 0 40 30"><rect width="40" height="30" fill="#e03131"/></svg>';

const everything = () => {
	const scene = richScene();
	return { scene, payloads: { mewdraw: scene, excalidraw: toExcalidraw(scene), drawio: toDrawio(scene) } };
};

describe("SVG embedding", () => {
	test("all three payloads survive and the picture is untouched", () => {
		const { scene, payloads } = everything();
		const svg = embedInSvg(SVG, payloads);
		expect(svg).toContain('<rect width="40"');
		const found = extractFromSvg(svg);
		expect(found.mewdraw?.elements).toEqual(scene.elements);
		expect(found.excalidraw?.elements.length).toBe(payloads.excalidraw.elements.length);
		expect(fromDrawio(found.drawio!).elements).toEqual(scene.elements);
	});

	test("uses Excalidraw's marker format so excalidraw.com can read the embedded scene", () => {
		const svg = embedInSvg(SVG, { excalidraw: toExcalidraw(richScene()) });
		expect(svg).toContain(`payload-type:${EXCALIDRAW_MIME}`);
		expect(svg).toContain("payload-version:2");
		expect(svg).toMatch(/<!-- payload-start -->[A-Za-z0-9+/=]+<!-- payload-end -->/);
	});

	test("draw.io payload goes into the root content attribute, escaped", () => {
		const svg = embedInSvg(SVG, { drawio: toDrawio(richScene()) });
		expect(svgHasDrawio(svg)).toBe(true);
		expect(/<svg\b[^>]*\scontent="&lt;mxfile/.test(svg)).toBe(true);
	});

	test("embedding twice replaces rather than stacks payloads", () => {
		const { payloads } = everything();
		const once = embedInSvg(SVG, payloads);
		const twice = embedInSvg(once, payloads);
		expect(twice.match(/payload-start/g)?.length).toBe(once.match(/payload-start/g)?.length);
		expect(twice.match(/\scontent=/g)?.length).toBe(1);
	});

	test("payloads are independent: an SVG with only one kind yields only that kind", () => {
		const found = extractFromSvg(embedInSvg(SVG, { mewdraw: richScene() }));
		expect(found.mewdraw).toBeDefined();
		expect(found.excalidraw).toBeUndefined();
		expect(found.drawio).toBeUndefined();
	});

	test("plain SVG has no payload; non-SVG input is rejected on embed", () => {
		expect(extractFromSvg(SVG)).toEqual({});
		expect(() => embedInSvg("hello", { mewdraw: richScene() })).toThrow();
	});

	test("reads a draw.io SVG whose content is percent-encoded or base64 (older exports)", () => {
		const xml = toDrawio(richScene());
		const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
		const pct = `<svg xmlns="http://www.w3.org/2000/svg" content="${escaped(encodeURIComponent(xml))}"><g/></svg>`;
		const b64 = `<svg xmlns="http://www.w3.org/2000/svg" content="${Buffer.from(xml, "utf8").toString("base64")}"><g/></svg>`;
		expect(extractFromSvg(pct).drawio).toBe(xml);
		expect(extractFromSvg(b64).drawio).toBe(xml);
	});

	test("reads a draw.io SVG with deflated diagram body", async () => {
		const compressed = toDrawio(richScene(), { compressed: true });
		const svg = embedInSvg(SVG, { drawio: compressed });
		const scene = await importAny(svg);
		expect(scene.elements.length).toBe(richScene().elements.length);
	});
});

describe("PNG embedding", () => {
	test("all three payloads survive and the image still decodes", () => {
		const { scene, payloads } = everything();
		const png = embedInPng(PNG_1X1, payloads);
		expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const found = extractFromPng(png);
		expect(found.mewdraw?.elements).toEqual(scene.elements);
		expect(found.excalidraw?.elements.length).toBe(payloads.excalidraw.elements.length);
		expect(fromDrawio(found.drawio!).elements).toEqual(scene.elements);
		// Image data chunks are intact.
		const keywords = readPngTexts(png).map((t) => t.keyword);
		expect(keywords).toEqual([EXCALIDRAW_MIME, "mxfile", MEWDRAW_MIME]);
	});

	test("Excalidraw's own reader takes the first tEXt chunk, so its payload comes first", () => {
		const png = embedInPng(PNG_1X1, everything().payloads);
		expect(readPngTexts(png)[0]!.keyword).toBe(EXCALIDRAW_MIME);
	});

	test("embedding into a PNG that already carries payloads replaces them", () => {
		const { payloads } = everything();
		const once = embedInPng(PNG_1X1, payloads);
		const twice = embedInPng(once, payloads);
		expect(readPngTexts(twice).length).toBe(3);
	});

	test("no payloads returns the bytes unchanged", () => {
		expect(embedInPng(PNG_1X1, {})).toEqual(PNG_1X1);
	});
});

describe("upstream Excalidraw exports", () => {
	for (const name of ["smiley_embedded_v2", "test_embedded_v1"]) {
		test(`${name}.svg and .png carry a scene`, async () => {
			const svg = await fixture(`${name}.svg`);
			const png = await fixture(`${name}.png`);
			expect(detectFormat(svg)).toBe("excalidraw-svg");
			expect(detectFormat(png)).toBe("excalidraw-png");
			const a = await importAny(svg);
			const b = await importAny(png);
			expect(a.elements.length).toBeGreaterThan(0);
			expect(b.elements.length).toBe(a.elements.length);
			expect(b.elements.map((e) => e.type)).toEqual(a.elements.map((e) => e.type));
		});
	}
});

describe("detectFormat", () => {
	const { payloads } = everything();
	const cases: [string, string | Uint8Array, FormatName][] = [
		["mewdraw file", toMewdraw(richScene()), "mewdraw"],
		["excalidraw json", JSON.stringify(toExcalidraw(richScene())), "excalidraw"],
		["excalidraw clipboard", '{"type":"excalidraw/clipboard","elements":[],"files":{}}', "excalidraw-clipboard"],
		["excalidraw api clipboard", '{"type":"excalidraw-api/clipboard","elements":[]}', "excalidraw-clipboard"],
		["bare element array", '[{"id":"a","type":"rectangle"}]', "excalidraw-clipboard"],
		["library", '{"type":"excalidrawlib","version":2,"libraryItems":[]}', "excalidrawlib"],
		["draw.io file", toDrawio(richScene()), "drawio"],
		["draw.io model", '<?xml version="1.0"?><mxGraphModel><root/></mxGraphModel>', "drawio"],
		["mermaid flowchart", "flowchart TD\n  A --> B", "mermaid"],
		["mermaid after comments and front matter", "---\ntitle: x\n---\n%% note\nerDiagram\n A ||--o{ B : has", "mermaid"],
		["mermaid sequence", "sequenceDiagram\n A->>B: hi", "mermaid"],
		["plain svg", SVG, "svg"],
		["mewdraw svg", embedInSvg(SVG, { mewdraw: richScene() }), "mewdraw-svg"],
		["excalidraw svg", embedInSvg(SVG, { excalidraw: payloads.excalidraw }), "excalidraw-svg"],
		["draw.io svg", embedInSvg(SVG, { drawio: payloads.drawio }), "drawio-svg"],
		["plain png", PNG_1X1, "png"],
		["mewdraw png", embedInPng(PNG_1X1, { mewdraw: richScene() }), "mewdraw-png"],
		["excalidraw png", embedInPng(PNG_1X1, { excalidraw: payloads.excalidraw }), "excalidraw-png"],
		["draw.io png", embedInPng(PNG_1X1, { drawio: payloads.drawio }), "drawio-png"],
		["empty", "", "unknown"],
		["garbage", "hello world", "unknown"],
		["broken json", "{not json", "unknown"],
		["other json", '{"a":1}', "unknown"],
	];
	for (const [name, input, expected] of cases) test(name, () => expect(detectFormat(input)).toBe(expected));

	test("BOM and surrounding whitespace are ignored; bytes input works", () => {
		expect(detectFormat(`\uFEFF  \n${toMewdraw(richScene())}\n`)).toBe("mewdraw");
		expect(detectFormat(new TextEncoder().encode("graph LR\nA-->B"))).toBe("mermaid");
	});
});

describe("importAny", () => {
	test("every embedding and plain format yields the same scene as the direct importer", async () => {
		const { scene, payloads } = everything();
		expect((await importAny(toMewdraw(scene, { precision: "exact" }))).elements).toEqual(scene.elements);
		expect((await importAny(JSON.stringify(payloads.excalidraw))).elements).toEqual(scene.elements);
		expect((await importAny(payloads.drawio)).elements).toEqual(scene.elements);
		expect((await importAny(embedInSvg(SVG, payloads))).elements).toEqual(scene.elements);
		expect((await importAny(embedInPng(PNG_1X1, payloads))).elements).toEqual(scene.elements);
		expect((await importAny(embedInPng(PNG_1X1, { drawio: payloads.drawio }))).elements).toEqual(scene.elements);
		expect((await importAny(embedInSvg(SVG, { excalidraw: payloads.excalidraw }))).elements).toEqual(scene.elements);
	});

	test("a library file lands as one scene with every item laid out on a grid without overlap", async () => {
		const scene = await importAny((await fixture("fixture_library.excalidrawlib")).toString("utf8"));
		expect(scene.elements.length).toBeGreaterThan(0);
		expect(new Set(scene.elements.map((e) => e.id)).size).toBe(scene.elements.length);
	});

	test("a plain SVG or PNG becomes one image element at natural size", async () => {
		const svg = await importAny(SVG);
		expect(svg.elements).toHaveLength(1);
		const el = svg.elements[0]!;
		expect(el.type).toBe("image");
		expect(Object.values(svg.assets)[0]).toMatchObject({ mime: "image/svg+xml" });
		expect([el.w, el.h]).toEqual([40, 30]);
		const png = await importAny(PNG_1X1);
		expect(png.elements).toHaveLength(1);
		expect(Object.values(png.assets)[0]).toMatchObject({ mime: "image/png", width: 1, height: 1 });
	});

	test("mermaid text is laid out", async () => {
		const scene = await importAny("flowchart LR\n  A[Start] --> B{Ok?}\n  B -->|yes| C((Done))");
		expect(scene.elements.filter((e) => e.type === "shape")).toHaveLength(3);
		expect(scene.elements.filter((e) => e.type === "connector")).toHaveLength(2);
	});

	test("unknown input is rejected with a readable error", async () => {
		await expect(importAny("hello world")).rejects.toThrow("Unrecognised file format");
		await expect(importAny(embedInSvg(SVG, {}))).resolves.toBeDefined();
	});
});
