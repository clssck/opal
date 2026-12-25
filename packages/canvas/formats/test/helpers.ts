import {
	type ArrowHead,
	type ConnectorElement,
	type Element,
	type FreedrawElement,
	type Scene,
	type ShapeElement,
	type ShapeKind,
	type TableElement,
	type TextElement,
	DEFAULT_STYLE,
	createScene,
	elementBounds,
	normalizeLinear,
} from "@opal/canvas-model";

export const fixture = async (name: string): Promise<Buffer> =>
	Buffer.from(await Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).arrayBuffer());

export const ALL_SHAPES: ShapeKind[] = [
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
];

export const ALL_HEADS: ArrowHead[] = [
	"none",
	"arrow",
	"triangle",
	"triangle-outline",
	"dot",
	"circle-outline",
	"bar",
	"diamond",
	"diamond-outline",
	"one",
	"many",
	"one-only",
	"zero-or-one",
	"one-or-many",
	"zero-or-many",
];

const base = { angle: 0, groupIds: [], locked: false, version: 1, style: DEFAULT_STYLE };

export function shape(
	id: string,
	kind: ShapeKind,
	x: number,
	y: number,
	over: Partial<ShapeElement> = {},
): ShapeElement {
	return { ...base, id, type: "shape", shape: kind, x, y, w: 140, h: 90, label: { text: `${kind} label` }, ...over };
}

export function text(id: string, x: number, y: number, value: string, over: Partial<TextElement> = {}): TextElement {
	return { ...base, id, type: "text", x, y, w: 120, h: 25, text: value, autoSize: true, ...over };
}

/** Connector from absolute points; (x, y, w, h) follow the model's linear-element convention. */
export function connector(id: string, abs: [number, number][], over: Partial<ConnectorElement> = {}): ConnectorElement {
	return {
		...base,
		id,
		type: "connector",
		...normalizeLinear(abs),
		angle: 0,
		routing: "straight",
		startHead: "none",
		endHead: "arrow",
		...over,
	};
}

export function freedraw(id: string, abs: [number, number][], over: Partial<FreedrawElement> = {}): FreedrawElement {
	return {
		...base,
		id,
		type: "freedraw",
		...normalizeLinear(abs),
		angle: 0,
		pressures: abs.map((_, i) => 0.25 + (i % 3) * 0.25),
		...over,
	};
}

export function table(id: string, x: number, y: number, over: Partial<TableElement> = {}): TableElement {
	return {
		...base,
		id,
		type: "table",
		x,
		y,
		w: 220,
		h: 34 + 3 * 26,
		name: "orders",
		schema: "public",
		columns: [
			{ name: "id", dataType: "uuid", key: "pk" },
			{ name: "customer_id", dataType: "uuid", key: "fk", note: "customers.id" },
			{ name: "total", dataType: "numeric(10,2)", nullable: true },
		],
		...over,
	};
}

export const SVG_ASSET =
	'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24" viewBox="0 0 32 24"><rect width="32" height="24" fill="#3b82f6"/></svg>';

/** A scene exercising every element type, shape kind, arrowhead, routing, binding, group and frame. */
export function richScene(): Scene {
	const scene = createScene();
	scene.settings = { background: "#f8f9fa", grid: 20 };
	const els: Element[] = [];
	ALL_SHAPES.forEach((kind, i) => {
		els.push(
			shape(`s-${kind}`, kind, (i % 5) * 200, Math.floor(i / 5) * 140, {
				style: {
					...DEFAULT_STYLE,
					fill: i % 2 === 0 ? "#ffec99" : "transparent",
					fillStyle: i % 2 === 0 ? "solid" : "none",
					stroke: i % 3 === 0 ? "#e03131" : "#1e1e1e",
					radius: kind === "rectangle" ? 16 : 0,
					opacity: 0.8,
					strokeStyle: i === 1 ? "dashed" : "solid",
					roughness: i === 2 ? 2 : 1,
				},
				angle: i === 3 ? 0.35 : 0,
				...(i === 4 ? { groupIds: ["grp-b", "grp-a"] } : {}),
				...(i === 5 ? { locked: true, link: "https://example.com/x" } : {}),
				...(i === 6 ? { data: { custom: { n: 1 } } } : {}),
			}),
		);
	});
	els.push(
		text("t-1", 20, 300, "Hello\nworld", {
			style: { ...DEFAULT_STYLE, fontFamily: "sans", fontSize: 28, textAlign: "left", textColor: "#1971c2" },
		}),
	);
	els.push(
		text("t-2", 220, 300, "wrapped text box", {
			autoSize: false,
			w: 90,
			h: 60,
			style: { ...DEFAULT_STYLE, fontFamily: "mono", fontSize: 16, textAlign: "right" },
		}),
	);

	ALL_HEADS.forEach((head, i) => {
		els.push(
			connector(
				`c-${head}`,
				[
					[0, 420 + i * 24],
					[160, 420 + i * 24],
				],
				{ startHead: i % 2 ? head : "none", endHead: head },
			),
		);
	});
	// Leaves the right-middle of s-rectangle (+4 gap), goes over the top and enters s-ellipse at its top point, so the bound geometry is self-consistent.
	els.push(
		connector(
			"c-elbow",
			[
				[144, 45],
				[170, 45],
				[170, -30],
				[270, -30],
				[270, 0],
			],
			{
				routing: "elbow",
				start: { elementId: "s-rectangle", anchor: [1, 0.5], gap: 4 },
				end: { elementId: "s-ellipse", gap: 0 },
				label: { text: "elbow" },
			},
		),
	);
	els.push(
		connector(
			"c-curved",
			[
				[700, 600],
				[760, 520],
				[820, 600],
			],
			{ routing: "curved", style: { ...DEFAULT_STYLE, strokeStyle: "dotted", strokeWidth: 4 } },
		),
	);
	els.push(
		connector(
			"c-left-up",
			[
				[900, 600],
				[820, 480],
				[760, 500],
			],
			{ startHead: "triangle", endHead: "diamond-outline" },
		),
	);
	els.push(
		freedraw("f-1", [
			[1000, 400],
			[1010, 380],
			[1030, 395],
			[1045, 360],
		]),
	);

	scene.assets["a-1"] = { id: "a-1", mime: "image/svg+xml", data: SVG_ASSET, width: 32, height: 24 };
	els.push({
		...base,
		id: "i-1",
		type: "image",
		assetId: "a-1",
		x: 1100,
		y: 100,
		w: 96,
		h: 72,
		label: { text: "icon", position: "below" },
	});
	els.push({ ...base, id: "fr-1", type: "frame", name: "Group A", x: -40, y: 560, w: 460, h: 260 });
	els.push(shape("s-in-frame", "rectangle", 0, 600, { frameId: "fr-1", w: 120, h: 60 }));
	els.push(table("tb-1", 500, 640));
	els.push(
		table("tb-2", 800, 700, {
			name: "customers",
			schema: undefined,
			h: 34 + 26,
			columns: [{ name: "id", dataType: "uuid", key: "pk-fk" }],
		}),
	);
	// Table connectors attach at row centres: row 1 of tb-1 (y = 34 + 1.5 * 26) and row 0 of tb-2 (y = 34 + 0.5 * 26).
	els.push(
		connector(
			"c-er",
			[
				[720, 713],
				[800, 747],
			],
			{
				startHead: "zero-or-many",
				endHead: "one-only",
				start: { elementId: "tb-1", anchor: [1, 73 / 112], gap: 0 },
				end: { elementId: "tb-2", anchor: [0, 47 / 60], gap: 0 },
			},
		),
	);
	scene.elements = els;
	return scene;
}

export function byId(scene: Scene): Map<string, Element> {
	return new Map(scene.elements.map((e) => [e.id, e]));
}

/** Rounded bounds, to compare geometry across formats that store integers or floats differently. */
export function bounds(el: Element): [number, number, number, number] {
	const b = elementBounds(el);
	return [Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h)];
}
