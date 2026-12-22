import { describe, expect, test } from "bun:test";
import { createScene, DEFAULT_STYLE, type Asset, type Element, type Scene } from "@opal/canvas-model";
import {
	emptyCanvas,
	isNotePath,
	parseCanvas,
	serializeCanvas,
	validateClipboard,
	validateInlineAsset,
} from "../src/file";

const PNG =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=";
const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const SVG_NS = "http://www.w3.org/2000/svg";
const ICON = `<svg xmlns="${SVG_NS}" viewBox="0 0 24 24"><defs><path id="shape" d="M0 0h24v24z"/></defs><use href="#shape" fill="currentColor"/></svg>`;
const EMBED = `<svg xmlns="${SVG_NS}" viewBox="0 0 24 24"><text x="3" y="16">A &amp; B</text></svg>`;

function sample(): Scene {
	const base = { x: -40, y: 30, w: 240, h: 130, angle: -0.75, style: { ...DEFAULT_STYLE }, locked: false, version: 3 };
	const body = { ...base, groupIds: ["service-group", "outer-group"], frameId: "diagram" };
	return {
		...createScene(),
		settings: { background: "#ecf1f8", grid: null, gridSize: 16 },
		assets: {
			logo: {
				id: "logo",
				mime: "image/svg+xml",
				data: ICON,
				width: 24,
				height: 24,
				source: { iconKey: "architecture:service", packId: "architecture", license: "CC-BY-4.0" },
			},
			note: { id: "note", mime: "image/svg+xml", data: EMBED, width: 24, height: 24 },
			mermaid: { id: "mermaid", mime: "image/svg+xml", data: EMBED, width: 24, height: 24 },
			photo: { id: "photo", mime: "image/png", data: PNG, width: 1, height: 1, hash: "a".repeat(64) },
			spare: { id: "spare", mime: "image/gif", data: GIF, width: 1, height: 1 },
		},
		elements: [
			{
				...base,
				id: "diagram",
				type: "frame",
				name: "Board \u2014 architecture",
				groupIds: [],
				angle: 0,
				w: 950,
				h: 680,
			},
			{
				...body,
				id: "service",
				type: "shape",
				shape: "cylinder",
				label: { text: "Orders", position: "above" },
				style: {
					...base.style,
					fill: "#72b3e6",
					fillStyle: "cross-hatch",
					strokeStyle: "dashed",
					roughness: 2,
					opacity: 0.7,
				},
				data: { opalLink: "Architecture/Orders API.md", extra: { values: [0, false, null, { key: 'text\n[{"}]]' }] } },
			},
			{
				...body,
				id: "customers",
				type: "table",
				name: "Customers",
				schema: "prod",
				columns: [
					{ name: "id", dataType: "uuid", key: "pk-fk", nullable: false, note: "Canonical key" },
					{ name: "name" },
				],
			},
			{
				...body,
				id: "flow",
				type: "connector",
				w: 12,
				h: 24,
				points: [
					[0, 0],
					[-12, 0],
					[-12, 24],
				],
				routing: "elbow",
				startHead: "one-only",
				endHead: "zero-or-many",
				label: { text: "customer_id" },
				start: { elementId: "service", anchor: [1, 0.5], gap: 4 },
				end: { elementId: "customers", gap: 4 },
			},
			{ ...body, id: "caption", type: "text", text: "Architecture\nsecond line", autoSize: false, locked: true },
			{
				...body,
				id: "mark",
				type: "freedraw",
				w: 14,
				h: 5,
				points: [
					[0, 0],
					[1.5, 3],
					[14, -2],
				],
				pressures: [0.2, 0.7, 0.9],
			},
			{
				...body,
				id: "icon",
				type: "image",
				assetId: "logo",
				data: { opalArchitecture: "service: orders\nicon: logo" },
			},
			{ ...body, id: "image", type: "image", assetId: "photo", label: { text: "A raster image", position: "below" } },
			{ ...body, id: "query", type: "image", assetId: "mermaid", data: { opalMermaid: "flowchart LR\n  A --> B" } },
			{ ...body, id: "spec", type: "image", assetId: "note", data: { opalNote: "Architecture/Design.md" } },
		],
	};
}

function open(scene: Scene) {
	return parseCanvas(JSON.stringify({ ...scene, kind: "opal-canvas" }));
}

function withAssets(asset: Asset): Scene {
	return { ...createScene(), assets: { [asset.id]: asset } };
}

function patchElement(scene: Scene, id: string, patch: Partial<Element>): Scene {
	return { ...scene, elements: scene.elements.map((el) => (el.id === id ? ({ ...el, ...patch } as Element) : el)) };
}

describe(".opalcanvas files", () => {
	test("uses the external envelope for an empty board without renaming the model", () => {
		const source = emptyCanvas();
		expect(JSON.parse(source)).toEqual({ ...createScene(), kind: "opal-canvas", version: 1 });
		expect(source).not.toContain("mewdraw");
		expect(parseCanvas(source)).toEqual(createScene());
	});

	test("retains rich live elements, bound arrows, groups, vault metadata, and exact asset text", () => {
		const original = sample();
		const source = serializeCanvas(original);
		expect(parseCanvas(source)).toEqual(original);
		expect(serializeCanvas(parseCanvas(source))).toBe(source);
	});

	test("refuses malformed, unknown, and unsupported versions without upgrading them", () => {
		const valid = emptyCanvas();
		expect(() => parseCanvas("{")).toThrow("expected JSON");
		expect(() => parseCanvas(JSON.stringify(createScene()))).toThrow("wrong file kind");
		expect(() => parseCanvas(valid.replace('"version":1', '"version":2'))).toThrow("unsupported file version");
		expect(() => open({ ...createScene(), presentation: { slides: [] } })).toThrow("unsupported scene");
		expect(() => parseCanvas(valid.replace('"assets":{}', '"assets":[]'))).toThrow("unsupported scene");
		expect(() => parseCanvas(valid.replace('"version":1', '"version":2,"ver\\u0073ion":1'))).toThrow(
			"duplicate property",
		);
	});

	test("refuses prototype keys and size and depth attacks", () => {
		const source = serializeCanvas(sample());
		expect(() => parseCanvas(source.replace('"extra":', '"\\u005f_proto__":{"polluted":true},"extra":'))).toThrow(
			"unsafe",
		);
		expect(() => parseCanvas(source.replace('"extra":', '"constructor":{},"extra":'))).toThrow("unsafe");
		expect(() => parseCanvas("[".repeat(33) + "0" + "]".repeat(33))).toThrow("too deeply nested");
		expect(() => parseCanvas(" ".repeat(32 * 1024 * 1024 + 1))).toThrow("file too large");
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(() => serializeCanvas(patchElement(sample(), "service", { data: circular }))).toThrow("invalid element");
	});

	test("does not silently repair malformed geometry or invalid references", () => {
		const board = sample();
		const source = serializeCanvas(board);
		expect(() => parseCanvas(source.replace('"x":-40', '"x":1e9999'))).toThrow("invalid element");
		expect(() => serializeCanvas(patchElement(board, "service", { angle: NaN }))).toThrow("invalid element");
		expect(() => open(patchElement(board, "mark", { pressures: [1] }))).toThrow("invalid pressures");
		expect(() => open(patchElement(board, "diagram", { frameId: "diagram" }))).toThrow("invalid frame reference");
		expect(() => open(patchElement(board, "flow", { start: { elementId: "flow", gap: 4 } }))).toThrow(
			"invalid connector target",
		);
		expect(() => open(patchElement(board, "image", { assetId: "nope" }))).toThrow("missing image asset");
		expect(() => open(patchElement(board, "icon", { id: "image" }))).toThrow("duplicate element ID");
		expect(() =>
			open(patchElement(board, "service", { style: { ...DEFAULT_STYLE, fill: "url(https://example.test/paint)" } })),
		).toThrow("invalid element");
	});

	test("shares one safe path rule for notes and vault links", () => {
		const board = sample();
		expect(isNotePath("Architecture/Design [v2].MD")).toBe(true);
		for (const path of [
			"../Private.md",
			"a//b.md",
			"/a.md",
			"D:\\Notes.md",
			"https://example.test/n.md",
			"a/%2e%2e/Outside.md",
			"a%5cOutside.md",
			"a%252fOutside.md",
			"a\u0000.md",
			"a.md#b.md",
			"a?file=b.md",
			"diagram.svg",
		]) {
			expect(isNotePath(path)).toBe(false);
			for (const key of ["opalLink", "opalNote"])
				expect(() => open(patchElement(board, "spec", { data: { [key]: path } }))).toThrow("invalid element");
		}
		expect(() => open(patchElement(board, "service", { link: "https://example.test/" }))).toThrow("invalid element");
		expect(() => open(patchElement(board, "query", { data: { opalMermaid: false } }))).toThrow("invalid element");
	});

	test("rejects remote, malformed and mislabelled raster data", () => {
		const photo = sample().assets.photo!;
		expect(() => open(withAssets({ ...photo, src: "/api/assets/remote" }))).toThrow("invalid inline asset");
		expect(() => open(withAssets({ ...photo, data: "https://example.test/p.png" }))).toThrow("wrong image MIME type");
		expect(() => open(withAssets({ ...photo, data: "data:image/png;base64,%%==" }))).toThrow("invalid base64 image");
		expect(() => open(withAssets({ ...photo, data: "data:image/png;base64,VEVTVA==" }))).toThrow(
			"invalid image dimensions or format",
		);
		expect(() => open(withAssets({ ...photo, data: PNG.slice(0, -16) }))).toThrow("invalid image dimensions or format");
		expect(() => open(withAssets({ ...photo, width: 2 }))).toThrow("invalid image dimensions or format");
		expect(() => open(withAssets({ ...photo, mime: "image/jpeg" }))).toThrow("wrong image MIME type");
	});

	test("rejects active SVG, network fetches, nested images and expansion bombs", () => {
		const icon = sample().assets.logo!;
		function check(body: string) {
			validateInlineAsset({ ...icon, data: `<svg xmlns="${SVG_NS}">${body}</svg>` });
		}
		expect(() => check("<script>alert(1)</script>")).toThrow("unsafe or noncanonical SVG");
		expect(() => check('<path d="M0 0" onclick="alert(1)"/>')).toThrow("unsafe or noncanonical SVG");
		expect(() => check('<use href="https://example.test/shapes.svg#icon"/>')).toThrow("unsafe or noncanonical SVG");
		expect(() => check(`<image href="${PNG}"/>`)).toThrow("nested SVG image");
		expect(() => check('<use href="#missing"/>')).toThrow("missing SVG target");
		expect(() => check('<g id="loop"><use href="#loop"/></g>')).toThrow("SVG too complex");
		expect(() => check("<text>a\u0001b</text>")).toThrow("invalid SVG characters");
		expect(() => check(`<text>${"X".repeat(2_000_000)}</text>`)).toThrow("SVG too large");
	});

	test("counts SVG raster surfaces in the aggregate image pixel limit", () => {
		const icon = sample().assets.logo!;
		const assets = (count: number) =>
			Object.fromEntries(
				Array.from({ length: count }, (_, i) => {
					const id = `svg${i}`;
					return [id, { ...icon, id, width: 256, height: 256 }];
				}),
			);
		expect(() => open({ ...createScene(), assets: assets(64) })).not.toThrow();
		expect(() => open({ ...createScene(), assets: assets(65) })).toThrow("too many image pixels");
	});

	test("validates clipboard drawings before insertion, allowing links outside a selection", () => {
		const board = sample();
		const flow = board.elements.find((el) => el.id === "flow")!;
		const clipboard = { type: `${board.kind}/clipboard`, version: 1, elements: [flow], assets: {} };
		expect(validateClipboard(JSON.stringify(clipboard))).toBe(true);
		expect(validateClipboard("{ conventional clipboard text")).toBe(false);
		expect(validateClipboard(JSON.stringify({ type: "text", value: "a".repeat(65_000) }))).toBe(false);
		expect(() => validateClipboard('{ incomplete non-JSON, brackets: ] "')).not.toThrow();
		expect(() => validateClipboard('{"type":"another app","constructor":"literal JSON"}')).not.toThrow();
		expect(() => validateClipboard(JSON.stringify({ ...clipboard, version: 2 }))).toThrow("unsupported clipboard");
		expect(() => validateClipboard(JSON.stringify({ ...clipboard, elements: [flow, flow] }))).toThrow(
			"duplicate element ID",
		);
		expect(() =>
			validateClipboard(JSON.stringify({ ...clipboard, elements: [{ ...flow, link: "javascript:alert(1)" }] })),
		).toThrow("invalid element");
		expect(() =>
			validateClipboard(
				JSON.stringify({
					...clipboard,
					assets: { logo: { ...board.assets.logo, data: "https://example.test/a.svg" } },
				}),
			),
		).toThrow();
		expect(() => validateClipboard(`{${" ".repeat(32 * 1024 * 1024)}}`)).toThrow("file too large");
	});
});
