import { describe, expect, test } from "bun:test";
import { createScene, DEFAULT_STYLE, type ImageElement, type ShapeElement } from "@opal/canvas-model";
import { exportCanvas } from "../src/export";

const PNG =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><text y="20">図</text><rect y="24" width="64" height="40" fill="currentColor"/></svg>';

function shape(id: string, patch: Partial<ShapeElement> = {}): ShapeElement {
	return {
		id,
		type: "shape",
		shape: "rectangle",
		x: 0,
		y: 0,
		w: 240,
		h: 64,
		angle: 0,
		groupIds: [],
		locked: false,
		version: 1,
		style: { ...DEFAULT_STYLE, fontFamily: "sans", roughness: 0 },
		...patch,
	};
}

function image(assetId: string, x: number, y: number, patch: Partial<ImageElement> = {}): ImageElement {
	const { type: _type, shape: _shape, ...base } = shape(assetId, { x, y, w: 64 });
	return { ...base, type: "image", assetId, ...patch };
}

function viewBox(svg: string): [number, number, number, number] {
	const match = /\bviewBox="([^"]+)"/.exec(svg);
	if (!match) throw new Error("Expected an SVG viewBox");
	return match[1]!.split(" ").map(Number) as [number, number, number, number];
}

describe("canvas export", () => {
	test("exports negative coordinates and outliers, Unicode text, offline SVG and raster assets", async () => {
		const scene = createScene();
		scene.elements.push(
			shape("caption", { x: -350, y: -110, label: { text: "Őrség & 東京 😀" } }),
			image("diagram", 80, 20),
			image("uploaded", 29_000, 1800),
		);
		scene.assets.diagram = { id: "diagram", mime: "image/svg+xml", data: SVG, width: 64, height: 64 };
		scene.assets.uploaded = { id: "uploaded", mime: "image/png", data: PNG, width: 1, height: 1 };
		scene.assets.unused = {
			id: "unused",
			mime: "image/svg+xml",
			width: 64,
			height: 64,
			src: "https://invalid.example/unused.svg",
		};
		const blob = await exportCanvas(scene, "svg");
		expect(blob.type).toBe("image/svg+xml");
		const svg = await blob.text();
		expect(svg).toContain("Őrség &amp; 東京 😀");
		const svgImage = /href="data:image\/svg\+xml;base64,([^"]+)"/.exec(svg)![1]!;
		expect(new TextDecoder().decode(Uint8Array.from(atob(svgImage), (c) => c.charCodeAt(0)))).toBe(SVG);
		expect(svg).toContain(`href="${PNG}"`);
		expect(svg).not.toContain("invalid.example");
		const [x, y, w, h] = viewBox(svg);
		expect(x).toBeLessThan(-350);
		expect(y).toBeLessThan(-110);
		expect(x + w).toBeGreaterThan(29_064);
		expect(y + h).toBeGreaterThan(1864);
	});

	test("embeds a repeated image payload only once at different sizes", async () => {
		const scene = createScene();
		scene.elements.push(image("shared", 0, 0), image("shared", 120, 80, { id: "second", w: 181, h: 42 }));
		scene.assets.shared = { id: "shared", mime: "image/svg+xml", data: SVG, width: 64, height: 64 };
		const svg = await (await exportCanvas(scene, "svg")).text();
		expect(svg.match(/data:image\/svg\+xml;base64,/g)).toHaveLength(1);
		const id = /<image id="([^"]+)" href="data:image\/svg\+xml;base64,/.exec(svg)![1]!;
		expect(svg).toContain(`<use href="#${id}" transform="translate(0 0) scale(64 64)"/>`);
		expect(svg).toContain(`<use href="#${id}" transform="translate(0 0) scale(181 42)"/>`);
	});

	test("keeps the actual SVG corners of a huge rotated object inside the viewBox", async () => {
		const scene = createScene();
		const rect = shape("angle", { x: -53_000, y: -64_000, w: 65_000, h: 4000, angle: 0.63 });
		scene.elements.push(rect);
		const svg = await (await exportCanvas(scene, "svg")).text();
		const [x, y, w, h] = viewBox(svg);
		const [a, b, c, d, e, f] = /transform="matrix\(([^)]+)\)"/.exec(svg)![1]!.split(" ").map(Number) as [
			number,
			number,
			number,
			number,
			number,
			number,
		];
		for (const lx of [0, rect.w])
			for (const ly of [0, rect.h]) {
				expect(a * lx + c * ly + e).toBeWithin(x, x + w);
				expect(b * lx + d * ly + f).toBeWithin(y, y + h);
			}
	});

	for (const format of ["svg", "png", "pdf"] as const) {
		test(`${format} rejects empty scenes and used assets that are missing or remote`, async () => {
			const scene = createScene();
			await expect(exportCanvas(scene, format)).rejects.toThrow(/empty/);
			scene.elements.push(image("picture", 0, 0));
			await expect(exportCanvas(scene, format)).rejects.toThrow(/missing or external/);
			scene.assets.picture = {
				id: "picture",
				mime: "image/png",
				width: 16,
				height: 16,
				data: "https://invalid.example/picture.png",
			};
			await expect(exportCanvas(scene, format)).rejects.toThrow(/missing or external/);
		});
	}
});
