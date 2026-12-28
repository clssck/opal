import { describe, expect, test } from "bun:test";
import {
	DEFAULT_STYLE,
	createScene,
	elementBounds,
	type ConnectorElement,
	type Element,
	type FreedrawElement,
	type ShapeElement,
	type TableElement,
	type TextElement,
} from "@opal/canvas-model";
import { buildDrawable, DrawableCache } from "../src/drawable";
import {
	connectorScenePath,
	headShapes,
	localToScene,
	sceneToLocal,
	shapePath,
	shapePolygon,
	tableHeight,
} from "../src/geometry";
import { elementsAt, elementsInBox, hitElement, topElementAt } from "../src/hit";
import { pointInPolygon, segmentPolygonHits } from "../src/math";
import { SpatialIndex } from "../src/spatial";
import { bytesToBase64, exportSvg } from "../src/svg";
import { layoutText, wrapText } from "../src/text";
import { scaleBucket } from "../src/raster";
import { seedFor } from "../src/seed";
import { indexBox } from "../src/engine";

function base(id: string, patch: Partial<Element> = {}) {
	return {
		id,
		x: 0,
		y: 0,
		w: 100,
		h: 60,
		angle: 0,
		style: { ...DEFAULT_STYLE },
		groupIds: [],
		locked: false,
		version: 1,
		...patch,
	};
}

function shape(id: string, patch: Partial<ShapeElement> = {}): ShapeElement {
	return { ...base(id), type: "shape", shape: "rectangle", ...patch } as ShapeElement;
}

function connector(id: string, points: [number, number][], patch: Partial<ConnectorElement> = {}): ConnectorElement {
	return {
		...base(id),
		type: "connector",
		points,
		routing: "straight",
		startHead: "none",
		endHead: "arrow",
		...patch,
	} as ConnectorElement;
}

describe("geometry", () => {
	test("local/scene transforms round-trip under rotation", () => {
		const el = shape("a", { x: 40, y: 20, w: 100, h: 50, angle: Math.PI / 3 });
		const s = localToScene(el, 10, 5);
		const l = sceneToLocal(el, s[0], s[1]);
		expect(l[0]).toBeCloseTo(10, 6);
		expect(l[1]).toBeCloseTo(5, 6);
	});

	test("linear bounds come from points even when they extend left/up of the first point", () => {
		const c = connector(
			"c",
			[
				[0, 0],
				[-50, -30],
			],
			{ x: 100, y: 100 },
		);
		expect(elementBounds(c)).toEqual({ x: 50, y: 70, w: 50, h: 30 });
	});

	test("every shape kind produces a path and a closed polygon", () => {
		const kinds = [
			"rectangle",
			"ellipse",
			"diamond",
			"triangle",
			"parallelogram",
			"hexagon",
			"cylinder",
			"document",
			"cloud",
			"note",
		] as const;
		for (const k of kinds) {
			expect(shapePath(k, 120, 80, 0).startsWith("M")).toBe(true);
			expect(shapePolygon(k, 120, 80).length).toBeGreaterThanOrEqual(3);
		}
	});

	test("segment/polygon hits find the outline crossing", () => {
		const poly = shapePolygon("rectangle", 100, 100);
		const hits = segmentPolygonHits([50, 50], [200, 50], poly);
		expect(hits[0]!.point[0]).toBeCloseTo(100, 6);
		expect(pointInPolygon([50, 50], poly)).toBe(true);
		expect(pointInPolygon([150, 50], poly)).toBe(false);
	});

	test("curved connectors sample into a dense polyline ending at the last point", () => {
		const c = connector(
			"c",
			[
				[0, 0],
				[50, 40],
				[100, 0],
			],
			{ routing: "curved" },
		);
		const path = connectorScenePath(c);
		expect(path.length).toBeGreaterThan(10);
		expect(path[path.length - 1]).toEqual([100, 0]);
	});

	test("crow's foot heads yield geometry; none yields nothing", () => {
		for (const h of ["one", "one-only", "many", "zero-or-one", "one-or-many", "zero-or-many"] as const) {
			expect(headShapes(h, [0, 0], [-1, 0], 16).length).toBeGreaterThan(0);
		}
		expect(headShapes("none", [0, 0], [-1, 0], 16)).toEqual([]);
		expect(tableHeight(3)).toBe(34 + 3 * 26);
	});
});

describe("hit testing", () => {
	test("unfilled shapes hit on the edge, not the interior; filled hit inside", () => {
		const empty = shape("a");
		expect(hitElement(empty, 50, 30, 4)).toBe(false);
		expect(hitElement(empty, 100, 30, 4)).toBe(true);
		const filled = shape("b", { style: { ...DEFAULT_STYLE, fill: "#ffcc00", fillStyle: "solid" } });
		expect(hitElement(filled, 50, 30, 4)).toBe(true);
		expect(hitElement(filled, 150, 30, 4)).toBe(false);
	});

	test("labels make the interior text area hittable", () => {
		const s = shape("a", { label: { text: "Hello" } });
		expect(hitElement(s, 50, 30, 2)).toBe(true);
		expect(hitElement(s, 8, 30, 2)).toBe(false);
	});

	test("connector hit tolerance and topmost ordering", () => {
		const line = connector(
			"l",
			[
				[0, 0],
				[100, 0],
			],
			{ x: 0, y: 100 },
		);
		expect(hitElement(line, 50, 103, 4)).toBe(true);
		expect(hitElement(line, 50, 112, 4)).toBe(false);
		const a = shape("a", { style: { ...DEFAULT_STYLE, fill: "#fff", fillStyle: "solid" } });
		const b = shape("b", { style: { ...DEFAULT_STYLE, fill: "#fff", fillStyle: "solid" } });
		expect(topElementAt([a, b], 50, 30, 2)?.id).toBe("b");
		expect(elementsAt([a, b], 50, 30, 2).map((e) => e.id)).toEqual(["b", "a"]);
	});

	test("a frame's border and title never win over an element at the same point, in either stacking order", () => {
		const fr = { ...base("f", { x: 0, y: 100, w: 400, h: 300 }), type: "frame", name: "Board" } as unknown as Element;
		const img = { ...base("i", { x: 40, y: 60, w: 100, h: 80 }), type: "image", assetId: "a" } as unknown as Element;
		for (const els of [
			[fr, img],
			[img, fr],
		]) {
			expect(topElementAt(els, 80, 100, 6)?.id).toBe("i");
			expect(topElementAt(els, 80, 85, 6)?.id).toBe("i");
			expect(elementsAt(els, 80, 100, 6).map((e) => e.id)).toEqual(["i", "f"]);
			expect(topElementAt(els, 200, 85, 6)?.id).toBe("f");
			expect(topElementAt(els, 300, 100, 6)?.id).toBe("f");
		}
	});

	test("locked elements are skipped and marquee modes differ", () => {
		const a = shape("a", { locked: true, style: { ...DEFAULT_STYLE, fill: "#fff", fillStyle: "solid" } });
		expect(topElementAt([a], 50, 30, 2)).toBeUndefined();
		const b = shape("b", { x: 200 });
		expect(elementsInBox([b], { x: 190, y: -10, w: 60, h: 100 }, "contain")).toHaveLength(0);
		expect(elementsInBox([b], { x: 190, y: -10, w: 60, h: 100 }, "intersect")).toHaveLength(1);
	});

	test("rotated shapes hit in their own frame", () => {
		const r = shape("r", {
			w: 200,
			h: 20,
			angle: Math.PI / 2,
			x: 0,
			y: 90,
			style: { ...DEFAULT_STYLE, fill: "#fff", fillStyle: "solid" },
		});
		// Centre (100, 100); rotated 90deg so it is a tall bar around x=100.
		expect(hitElement(r, 100, 10, 2)).toBe(true);
		expect(hitElement(r, 10, 100, 2)).toBe(false);
	});
});

describe("text layout", () => {
	test("wrapping respects width, newlines and breaks overlong words", () => {
		const font = "20px sans-serif";
		const lines = wrapText("alpha beta gamma\ndelta", 120, font);
		expect(lines.length).toBeGreaterThan(2);
		expect(lines[lines.length - 1]).toBe("delta");
		const long = wrapText("supercalifragilisticexpialidocious", 80, font);
		expect(long.length).toBeGreaterThan(1);
	});

	test("a shape label a few pixels too wide keeps its word whole; a much wider one still breaks", () => {
		const lines = (text: string, w: number) => {
			const el: ShapeElement = {
				...base("label", { w, h: 60 }),
				type: "shape",
				shape: "rectangle",
				style: { ...DEFAULT_STYLE, fontFamily: "mono", fontSize: 20 },
				label: { text },
			};
			return buildDrawable(el).ops.flatMap((op) => (op.kind === "text" ? op.lines : []));
		};
		// 144 px of text in a 159 px box with 8 px of padding on each side.
		expect(lines("Registration", 159)).toEqual(["Registration"]);
		expect(lines("Registration", 120).length).toBeGreaterThan(1);
		// The allowance is capped, so a long line never leaves a wide box.
		expect(lines("word ".repeat(85).trim(), 1000).length).toBeGreaterThan(1);
	});

	test("layout height is lines times line height", () => {
		const l = layoutText("a\nb\nc", { family: "sans", size: 16 });
		expect(l.lines).toHaveLength(3);
		expect(l.height).toBeCloseTo(3 * 16 * 1.25, 6);
	});
});

describe("drawables", () => {
	test("deterministic for the same element, different per id", () => {
		const a = buildDrawable(shape("same"));
		const b = buildDrawable(shape("same"));
		expect(JSON.stringify(a.ops)).toBe(JSON.stringify(b.ops));
		const c = buildDrawable(shape("other"));
		expect(JSON.stringify(c.ops)).not.toBe(JSON.stringify(a.ops));
		expect(seedFor("same")).toBe(seedFor("same"));
		expect(seedFor("")).toBeGreaterThan(0);
	});

	test("roughness 0 produces exact geometry without costly raster", () => {
		const d = buildDrawable(shape("x", { style: { ...DEFAULT_STYLE, roughness: 0 } }));
		expect(d.costly).toBe(false);
		expect(d.ops[0]).toMatchObject({ kind: "path", d: "M0 0H100V60H0Z" });
		expect(buildDrawable(shape("x")).costly).toBe(true);
	});

	test("every element type builds", () => {
		const text: TextElement = { ...base("t"), type: "text", text: "hi", autoSize: true } as TextElement;
		const free: FreedrawElement = {
			...base("f"),
			type: "freedraw",
			points: [
				[0, 0],
				[10, 5],
				[20, 0],
			],
			pressures: [],
		} as FreedrawElement;
		const table: TableElement = {
			...base("tb", { h: tableHeight(2), w: 200 }),
			type: "table",
			name: "users",
			columns: [
				{ name: "id", dataType: "int", key: "pk" },
				{ name: "org_id", key: "fk" },
			],
		} as TableElement;
		const frame = { ...base("fr"), type: "frame", name: "Frame" } as Element;
		const image = { ...base("im"), type: "image", assetId: "a1", label: { text: "icon" } } as Element;
		for (const el of [
			text,
			free,
			table,
			frame,
			image,
			connector(
				"c",
				[
					[0, 0],
					[100, 50],
				],
				{ endHead: "zero-or-many", label: { text: "has" } },
			),
		]) {
			const d = buildDrawable(el);
			expect(d.ops.length).toBeGreaterThan(0);
			expect(d.bounds.w).toBeGreaterThan(0);
		}
		expect(buildDrawable(free).costly).toBe(true);
		expect(buildDrawable(image).usesImages).toBe(true);
	});

	test("a pure move reuses the drawable; a style change rebuilds it", () => {
		const cache = new DrawableCache();
		const a = shape("m");
		const d1 = cache.get(a);
		const moved = { ...a, x: 500, version: 2 };
		expect(cache.get(moved)).toBe(d1);
		const restyled = { ...moved, version: 3, style: { ...moved.style, stroke: "#f00" } };
		expect(cache.get(restyled)).not.toBe(d1);
	});

	test("previews that were replaced are dropped, ones that stay are kept", () => {
		const cache = new DrawableCache();
		const a = shape("p1");
		const b = shape("p2");
		const kept = cache.get(a);
		cache.get(b);
		expect(cache.size).toBe(2);
		cache.discardReplaced([a, b], [a]);
		expect(cache.size).toBe(1);
		expect(cache.get(a)).toBe(kept);
		cache.discardReplaced([a], []);
		expect(cache.size).toBe(0);
	});
});

describe("spatial index and culling box", () => {
	test("query returns only intersecting ids, including huge elements", () => {
		const idx = new SpatialIndex(100);
		idx.set("a", { x: 0, y: 0, w: 50, h: 50 });
		idx.set("b", { x: 1000, y: 1000, w: 50, h: 50 });
		idx.set("huge", { x: -5000, y: -5000, w: 10000, h: 10000 });
		expect(idx.query({ x: 10, y: 10, w: 10, h: 10 }).sort()).toEqual(["a", "huge"]);
		idx.remove("a");
		expect(idx.query({ x: 10, y: 10, w: 10, h: 10 })).toEqual(["huge"]);
		idx.set("b", { x: 0, y: 0, w: 10, h: 10 });
		expect(idx.query({ x: 1, y: 1, w: 2, h: 2 }).sort()).toEqual(["b", "huge"]);
	});

	test("index box always covers the drawable bounds", () => {
		const el = shape("s", { x: 10, y: 10 });
		const d = buildDrawable(el);
		const box = indexBox(el);
		expect(box.x).toBeLessThanOrEqual(el.x + d.bounds.x);
		expect(box.x + box.w).toBeGreaterThanOrEqual(el.x + d.bounds.x + d.bounds.w);
	});

	test("raster buckets round up in half octaves", () => {
		expect(scaleBucket(1)).toBe(1);
		expect(scaleBucket(1.1)).toBeCloseTo(Math.SQRT2, 6);
		expect(scaleBucket(0.3)).toBeGreaterThanOrEqual(0.3);
	});
});

describe("svg export", () => {
	test("exports every element type with the same ops as the canvas and is stable", () => {
		const scene = createScene();
		scene.elements.push(
			shape("s1", { label: { text: "A & B" } }),
			connector(
				"c1",
				[
					[0, 0],
					[80, 40],
				],
				{ x: 120, y: 10, endHead: "many" },
			),
		);
		const a = exportSvg(scene);
		const b = exportSvg(scene);
		expect(a).toBe(b);
		expect(a.startsWith("<svg")).toBe(true);
		expect(a).toContain("A &amp; B");
		expect(a).toContain("<path");
		expect(a).not.toContain("NaN");
	});

	test("escapes every markup character in text and keeps base64 exact at chunk boundaries", () => {
		const scene = createScene();
		scene.elements.push(shape("s1", { label: { text: `&<>"` } }));
		expect(exportSvg(scene)).toContain(">&amp;&lt;&gt;&quot;</text>");
		const bytes = Uint8Array.from({ length: 0x8000 * 2 + 2 }, (_, i) => (i * 31) % 256);
		for (const n of [0, 1, 2, 3, 0x7fff, 0x8000, 0x8001, bytes.length]) {
			expect(bytesToBase64(bytes.subarray(0, n))).toBe(Buffer.from(bytes.subarray(0, n)).toString("base64"));
		}
	});

	test("elementIds limits the export and transparent background omits the rect", () => {
		const scene = createScene();
		scene.elements.push(shape("s1", { label: { text: "one" } }), shape("s2", { x: 400, label: { text: "two" } }));
		const only = exportSvg(scene, { elementIds: ["s2"], background: false, padding: 0 });
		expect(only).toContain("two");
		expect(only).not.toContain("one<");
		expect(only).not.toMatch(/<rect[^>]*fill="#ffffff"/);
		expect(only).toContain('viewBox="');
	});

	test("embedFonts before loading the font is an explicit error", () => {
		const scene = createScene();
		scene.elements.push(shape("s1", { label: { text: "hand" } }));
		expect(() => exportSvg(scene, { embedFonts: true })).toThrow(/loadHandFont/);
	});

	test("frame children are clipped", () => {
		const scene = createScene();
		scene.elements.push(
			{ ...base("fr", { w: 200, h: 200 }), type: "frame", name: "F" } as Element,
			shape("kid", { frameId: "fr" }),
		);
		expect(exportSvg(scene)).toContain("clip-path=");
	});

	test("a dark export maps scene colours but images keep theirs; only currentColor glyphs take the ink", () => {
		const logo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path fill="#262a38" d="M0 0h8v8z"/></svg>';
		const glyph =
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" fill="currentColor"><path d="M0 0h8v8z"/></svg>';
		const scene = createScene();
		scene.assets = {
			logo: { id: "logo", mime: "image/svg+xml", data: logo, width: 8, height: 8 },
			glyph: { id: "glyph", mime: "image/svg+xml", data: glyph, width: 8, height: 8 },
		};
		scene.elements.push(
			shape("s1", { label: { text: "box" } }),
			{ ...base("i1"), type: "image", assetId: "logo" } as Element,
			{ ...base("i2", { x: 200 }), type: "image", assetId: "glyph" } as Element,
		);
		const decode = (svg: string, n: number) =>
			Buffer.from([...svg.matchAll(/href="data:image\/svg\+xml;base64,([^"]+)"/g)][n]![1]!, "base64").toString();
		const light = exportSvg(scene);
		const dark = exportSvg(scene, { theme: "dark" });
		expect(light).toContain('fill="#ffffff"');
		expect(dark).toContain('fill="#121212"');
		expect(dark).not.toContain('fill="#ffffff"');
		for (const svg of [light, dark, exportSvg(scene, { theme: "dim" })]) expect(decode(svg, 0)).toBe(logo);
		expect(decode(light, 1)).toBe(glyph);
		expect(decode(dark, 1)).toContain('color="#ededed"');
		expect(decode(exportSvg(scene, { theme: "dim" }), 1)).toContain('color="#abb2bf"');
	});
});
