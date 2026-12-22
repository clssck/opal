import { describe, expect, test } from "bun:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { ConnectorElement, ShapeElement, TableElement, TextElement } from "@opal/canvas-model";
import { compressDiagram, decompressDiagram, drawioPageCount, fromDrawio, importAny, toDrawio } from "../src";
import { ALL_HEADS, ALL_SHAPES, bounds, byId, connector, richScene, shape } from "./helpers";

const MODEL_OPEN =
	'<mxGraphModel dx="800" dy="600" grid="1" gridSize="10" page="1" pageWidth="827" pageHeight="1169" background="#fafafa"><root><mxCell id="0"/><mxCell id="1" parent="0"/>';
const MODEL_CLOSE = "</root></mxGraphModel>";

const NATIVE_CELLS = [
	'<mxCell id="2" value="Start" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;strokeWidth=3;fontSize=16;fontColor=#333333;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>',
	'<mxCell id="3" value="Decide&lt;br&gt;&lt;b&gt;now&lt;/b&gt; &amp;amp; here" style="rhombus;whiteSpace=wrap;html=1;dashed=1;opacity=50;rotation=30;" vertex="1" parent="1"><mxGeometry x="260" y="30" width="100" height="80" as="geometry"/></mxCell>',
	'<mxCell id="4" value="yes" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;endFill=1;startArrow=oval;startFill=0;" edge="1" parent="1" source="2" target="3"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="100" y="150"/><mxPoint x="310" y="150"/></Array></mxGeometry></mxCell>',
	'<mxCell id="5" value="" style="ellipse;whiteSpace=wrap;html=1;aspect=fixed;" vertex="1" parent="1"><mxGeometry x="400" y="40" width="60" height="60" as="geometry"/></mxCell>',
	'<mxCell id="6" value="Free text" style="text;html=1;align=left;verticalAlign=top;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry x="40" y="200" width="100" height="30" as="geometry"/></mxCell>',
	'<mxCell id="7" style="endArrow=none;html=1;dashed=1;dashPattern=1 3;" edge="1" parent="1"><mxGeometry width="50" height="50" relative="1" as="geometry"><mxPoint x="200" y="300" as="sourcePoint"/><mxPoint x="400" y="320" as="targetPoint"/></mxGeometry></mxCell>',
	'<mxCell id="8" value="Container" style="swimlane;whiteSpace=wrap;html=1;startSize=30;" vertex="1" parent="1"><mxGeometry x="500" y="200" width="240" height="160" as="geometry"/></mxCell>',
	'<mxCell id="9" value="Inside" style="rounded=0;whiteSpace=wrap;html=1;" vertex="1" parent="8"><mxGeometry x="20" y="50" width="100" height="50" as="geometry"/></mxCell>',
	'<mxCell id="10" value="" style="shape=image;imageAspect=0;aspect=fixed;image=data:image/svg+xml,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCI+PHJlY3Qgd2lkdGg9IjEwIiBoZWlnaHQ9IjEwIi8+PC9zdmc+;" vertex="1" parent="1"><mxGeometry x="600" y="40" width="48" height="48" as="geometry"/></mxCell>',
].join("");

const nativeXml = `<mxfile host="app.diagrams.net"><diagram id="p1" name="Page-1">${MODEL_OPEN}${NATIVE_CELLS}${MODEL_CLOSE}</diagram><diagram id="p2" name="Second">${MODEL_OPEN}<mxCell id="2" value="Other" style="rounded=0;" vertex="1" parent="1"><mxGeometry x="1" y="2" width="30" height="40" as="geometry"/></mxCell>${MODEL_CLOSE}</diagram></mxfile>`;

describe("draw.io compression", () => {
	test("encodes like draw.io: base64(deflateRaw(encodeURIComponent(xml))), readable by plain zlib", () => {
		const xml = `${MODEL_OPEN}<mxCell id="2" value="é ü 😀" vertex="1" parent="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>${MODEL_CLOSE}`;
		// Deflate streams differ between zlib and fflate, so compare through the inverse transform instead of bytes.
		const mine = compressDiagram(xml);
		expect(decodeURIComponent(inflateRawSync(Buffer.from(mine, "base64")).toString("utf8"))).toBe(xml);
		const reference = deflateRawSync(Buffer.from(encodeURIComponent(xml), "utf8")).toString("base64");
		expect(decompressDiagram(reference)).toBe(xml);
		expect(decompressDiagram(mine)).toBe(xml);
	});
});

describe("draw.io import of native files", () => {
	test("reads shapes, styles, html labels, rotation and edges", () => {
		const scene = fromDrawio(nativeXml);
		const els = byId(scene);
		expect(scene.settings.background).toBe("#fafafa");
		expect(scene.settings.grid).toBe(10);

		const start = els.get("2") as ShapeElement;
		expect(start).toMatchObject({ type: "shape", shape: "rectangle", x: 40, y: 40, w: 120, h: 60 });
		expect(start.label?.text).toBe("Start");
		expect(start.style).toMatchObject({
			fill: "#dae8fc",
			stroke: "#6c8ebf",
			strokeWidth: 3,
			fontSize: 16,
			textColor: "#333333",
		});
		expect(start.style.radius).toBeGreaterThan(0);

		const decide = els.get("3") as ShapeElement;
		expect(decide.shape).toBe("diamond");
		expect(decide.label?.text).toBe("Decide\nnow & here");
		expect(decide.style).toMatchObject({ strokeStyle: "dashed", opacity: 0.5 });
		expect(decide.angle).toBeCloseTo((30 * Math.PI) / 180, 5);

		const text = els.get("6") as TextElement;
		expect(text).toMatchObject({ type: "text", text: "Free text" });
		expect(text.style.textAlign).toBe("left");
	});

	test("edges keep terminals, markers and waypoints", () => {
		const edge = byId(fromDrawio(nativeXml)).get("4") as ConnectorElement;
		expect(edge.type).toBe("connector");
		expect(edge.start?.elementId).toBe("2");
		expect(edge.end?.elementId).toBe("3");
		expect(edge.routing).toBe("elbow");
		expect(edge.endHead).toBe("triangle");
		expect(edge.startHead).toBe("circle-outline");
		expect(edge.label?.text).toBe("yes");
		expect(edge.points.length).toBeGreaterThanOrEqual(2);
	});

	test("dangling edges use their source and target points", () => {
		const edge = byId(fromDrawio(nativeXml)).get("7") as ConnectorElement;
		expect(edge.start).toBeUndefined();
		expect(edge.end).toBeUndefined();
		expect(edge.x).toBe(200);
		expect(edge.y).toBe(300);
		expect(edge.points.at(-1)).toEqual([200, 20]);
		expect(edge.style.strokeStyle).not.toBe("solid");
		expect(edge.endHead).toBe("none");
	});

	test("swimlane children keep position relative to the page and join a frame", () => {
		const els = byId(fromDrawio(nativeXml));
		const frame = els.get("8");
		expect(frame?.type).toBe("frame");
		const inside = els.get("9")!;
		expect(inside.frameId).toBe("8");
		// Child geometry in draw.io is relative to its parent; Mewdraw stores page coordinates.
		expect([inside.x, inside.y]).toEqual([520, 250]);
	});

	test("embedded svg image becomes an asset", () => {
		const scene = fromDrawio(nativeXml);
		const image = byId(scene).get("10")!;
		expect(image.type).toBe("image");
		if (image.type !== "image") return;
		expect(scene.assets[image.assetId]?.mime).toBe("image/svg+xml");
		expect(scene.assets[image.assetId]?.data).toContain("<rect");
	});

	test("selects pages and reports the page count", () => {
		expect(drawioPageCount(nativeXml)).toBe(2);
		const second = fromDrawio(nativeXml, { page: 1 });
		expect(second.elements).toHaveLength(1);
		expect(second.elements[0]).toMatchObject({ x: 1, y: 2, w: 30, h: 40 });
	});

	test("compressed diagram bodies import the same as plain ones", () => {
		const body = `${MODEL_OPEN}${NATIVE_CELLS}${MODEL_CLOSE}`;
		const compressed = `<mxfile><diagram id="p1" name="Page-1">${compressDiagram(body)}</diagram></mxfile>`;
		const plain = `<mxfile><diagram id="p1" name="Page-1">${body}</diagram></mxfile>`;
		expect(fromDrawio(compressed)).toEqual(fromDrawio(plain));
	});

	test("a bare mxGraphModel (clipboard / embed form) imports", () => {
		const scene = fromDrawio(`${MODEL_OPEN}${NATIVE_CELLS}${MODEL_CLOSE}`);
		expect(scene.elements.length).toBeGreaterThan(5);
	});

	test("importAny routes draw.io XML", async () => {
		expect((await importAny(nativeXml)).elements.length).toBeGreaterThan(5);
	});

	test("rejects non draw.io XML", () => {
		expect(() => fromDrawio("<html></html>")).toThrow();
	});
});

describe("draw.io export", () => {
	test("is well-formed draw.io: root cells 0 and 1, vertex/edge flags, relative terminals", () => {
		const xml = toDrawio(richScene());
		expect(xml.startsWith("<mxfile")).toBe(true);
		expect(xml).toContain('<mxCell id="0"/>');
		expect(xml).toContain('<mxCell id="1" parent="0"/>');
		expect(xml).toMatch(/source="s-rectangle"/);
		expect(xml).toMatch(/endArrow=/);
	});

	test("compressed output decompresses to the same model", () => {
		const scene = richScene();
		const plain = toDrawio(scene);
		const packed = toDrawio(scene, { compressed: true });
		expect(packed.length).toBeLessThan(plain.length);
		expect(packed).not.toContain("<mxCell");
		expect(fromDrawio(packed)).toEqual(fromDrawio(plain));
	});

	test("maps every arrowhead to a marker draw.io knows", () => {
		const known: Record<string, true> = Object.fromEntries(
			[
				"none",
				"open",
				"block",
				"classic",
				"oval",
				"diamond",
				"dash",
				"ERone",
				"ERmany",
				"ERmandOne",
				"ERoneToMany",
				"ERzeroToOne",
				"ERzeroToMany",
				"openThin",
				"async",
				"box",
				"halfCircle",
				"cross",
				"circlePlus",
				"baseDash",
				"doubleBlock",
			].map((m) => [m, true]),
		);
		const scene = richScene();
		scene.elements = ALL_HEADS.map((head, i) =>
			connector(
				`h${i}`,
				[
					[0, i * 10],
					[100, i * 10],
				],
				{ startHead: head, endHead: head },
			),
		);
		const xml = toDrawio(scene, { exact: false });
		for (const m of xml.matchAll(/(?:startArrow|endArrow)=([A-Za-z]+)/g)) expect(known[m[1]!], m[1]).toBe(true);
	});
});

describe("draw.io round trip", () => {
	test("exact: Mewdraw -> draw.io -> Mewdraw is identical", () => {
		const scene = richScene();
		const back = fromDrawio(toDrawio(scene));
		expect(back.settings).toEqual(scene.settings);
		expect(back.assets).toEqual(scene.assets);
		expect(back.elements).toEqual(scene.elements);
	});

	test("exact survives compression", () => {
		const scene = richScene();
		expect(fromDrawio(toDrawio(scene, { compressed: true })).elements).toEqual(scene.elements);
	});

	test("exact across every shape kind and arrowhead individually", () => {
		for (const kind of ALL_SHAPES) {
			const scene = richScene();
			scene.elements = [shape("x", kind, 10, 20, { angle: 0.4, label: { text: "a\nb <c> & d" } })];
			expect(fromDrawio(toDrawio(scene)).elements).toEqual(scene.elements);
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
					{ startHead: head, endHead: head, routing: "elbow" },
				),
			];
			expect(fromDrawio(toDrawio(scene)).elements).toEqual(scene.elements);
		}
	});

	test("without embedded originals the field conversion keeps geometry, labels, style and bindings", () => {
		const scene = richScene();
		const back = fromDrawio(toDrawio(scene, { exact: false }));
		const mine = byId(back);
		for (const el of scene.elements) {
			if (el.type === "freedraw") continue;
			const got = mine.get(el.id);
			expect(got, el.id).toBeDefined();
			if (el.type === "text" || el.type === "table" || el.type === "frame") continue;
			expect(got!.type, el.id).toBe(el.type);
			const [x, y, w, h] = bounds(el);
			const [gx, gy, gw, gh] = bounds(got!);
			expect(Math.abs(gx - x), `${el.id} x`).toBeLessThanOrEqual(1);
			expect(Math.abs(gy - y), `${el.id} y`).toBeLessThanOrEqual(1);
			expect(Math.abs(gw - w), `${el.id} w`).toBeLessThanOrEqual(1);
			expect(Math.abs(gh - h), `${el.id} h`).toBeLessThanOrEqual(1);
		}
		const rect = mine.get("s-rectangle") as ShapeElement;
		expect(rect.shape).toBe("rectangle");
		expect(rect.label?.text).toBe("rectangle label");
		expect(rect.style.fill).toBe("#ffec99");
		const tb = mine.get("tb-1") as TableElement;
		expect(tb.type).toBe("table");
		expect(tb.columns.map((c) => c.name)).toEqual(["id", "customer_id", "total"]);
		const er = mine.get("c-er") as ConnectorElement;
		expect(er.start?.elementId).toBe("tb-1");
		expect(er.end?.elementId).toBe("tb-2");
		expect(er.startHead).toBe("zero-or-many");
		expect(er.endHead).toBe("one-only");
	});

	test("editing an exported cell in draw.io wins over the stored original", () => {
		const scene = richScene();
		const xml = toDrawio(scene);
		const edited = xml
			.replace(/(id="s-rectangle"[\s\S]*?)fillColor=#ffec99/, "$1fillColor=#b2f2bb")
			.replace(/(id="s-rectangle"[\s\S]*?)<mxGeometry width="140"/, '$1<mxGeometry x="500" width="140"');
		expect(edited).not.toBe(xml);
		const back = byId(fromDrawio(edited));
		const moved = back.get("s-rectangle") as ShapeElement;
		expect(moved.style.fill).toBe("#b2f2bb");
		expect(moved.x).toBe(500);
		expect(moved.label?.text).toBe("rectangle label");
		expect(back.get("s-ellipse")).toEqual(byId(scene).get("s-ellipse"));
	});
});
