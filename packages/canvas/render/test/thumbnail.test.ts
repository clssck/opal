import { describe, expect, test } from "bun:test";
import {
	DEFAULT_STYLE,
	createScene,
	type Element,
	type FrameElement,
	type Scene,
	type ShapeElement,
	type TextElement,
} from "@opal/canvas-model";
import type { StaticBackend } from "../src/backend";
import { StaticEngine } from "../src/engine";
import { exportSvg } from "../src/svg";

/** What the autosave sends as a board's thumbnail. */
const THUMBNAIL = { padding: 24, background: true } as const;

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

const shape = (id: string, patch: Partial<ShapeElement> = {}) =>
	({ ...base(id), type: "shape", shape: "rectangle", ...patch }) as ShapeElement;
const text = (id: string, value: string, patch: Partial<TextElement> = {}) =>
	({ ...base(id), type: "text", text: value, autoSize: true, ...patch }) as TextElement;
const frame = (id: string, patch: Partial<FrameElement> = {}) =>
	({ ...base(id, { w: 300, h: 200 }), type: "frame", name: "Frame", ...patch }) as FrameElement;

function board(): Scene {
	const scene = createScene();
	scene.settings.background = "#fafafa";
	scene.elements = [
		frame("f", { x: -40, y: 10 }),
		shape("a", { x: 10, y: 20, frameId: "f" }),
		shape("b", { x: 400, y: 300, w: 80, h: 80, angle: 0.4, shape: "ellipse", label: { text: "hello" } }),
		text("t", "caption", { x: -200, y: 500 }),
	];
	return scene;
}

/** The mirror a render host keeps: elements and z-order arrive as deltas, no asset bytes. */
function mirror(scene: Scene): StaticEngine {
	const engine = new StaticEngine({
		name: "none",
		surface: undefined as never,
		draw() {},
		dispose() {},
	} satisfies StaticBackend);
	engine.apply({
		upsert: [...scene.elements].reverse(),
		remove: [],
		order: scene.elements.map((e) => e.id),
		background: scene.settings.background,
		grid: scene.settings.grid,
	});
	return engine;
}

describe("board thumbnail rendered from the host's mirror", () => {
	test("is the same SVG document the main thread would export, without assets", () => {
		const scene = board();
		const onMain = exportSvg({ ...scene, assets: {} }, THUMBNAIL);
		expect(mirror(scene).exportSvg(THUMBNAIL)).toBe(onMain);
	});

	test("keeps the type, the dimensions and the padded box of the stored thumbnail", () => {
		const svg = mirror(board()).exportSvg(THUMBNAIL);
		expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="')).toBe(true);
		expect(svg.endsWith("</svg>")).toBe(true);
		// Content spans x -200..480 and y 10..580 before 24 units of padding on every side (the rotated ellipse stays inside).
		const head = /^<svg [^>]*width="([\d.]+)" height="([\d.]+)" viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/.exec(
			svg,
		)!;
		const [, w, h, x, y, vw, vh] = head.map(Number);
		expect([w, h]).toEqual([vw!, vh!]);
		expect(w).toBeGreaterThanOrEqual(680 + 48);
		expect(h).toBeGreaterThanOrEqual(570 + 48);
		expect(x).toBeLessThanOrEqual(-224);
		expect(y).toBeLessThanOrEqual(-14);
		expect(svg).toContain('fill="#fafafa"');
	});

	test("follows later deltas: a removed element and a changed background", () => {
		const scene = board();
		const engine = mirror(scene);
		engine.apply({ upsert: [], remove: ["t"], order: ["f", "a", "b"], background: "#101010" });
		const next: Scene = {
			...scene,
			elements: scene.elements.filter((e) => e.id !== "t"),
			settings: { ...scene.settings, background: "#101010" },
			assets: {},
		};
		expect(engine.exportSvg(THUMBNAIL)).toBe(exportSvg(next, THUMBNAIL));
	});

	test("an image is the dashed placeholder, not its bytes", () => {
		const scene = board();
		scene.assets.img = {
			id: "img",
			mime: "image/png",
			data: "data:image/png;base64,AAAA",
			width: 10,
			height: 10,
		} as Scene["assets"][string];
		scene.elements.push({ ...base("i", { x: 700, y: 0 }), type: "image", assetId: "img" } as Element);
		const svg = mirror(scene).exportSvg(THUMBNAIL);
		expect(svg).not.toContain("<image");
		expect(svg).not.toContain("base64");
		expect(svg).toContain("stroke-dasharray");
	});
});

/** What a browser gives the worker: a 2d context that records nothing and a canvas that encodes to a blob of the size `bytesOf` says. */
function withFakeCanvas(
	bytesOf: (width: number, height: number) => number,
	webp: boolean,
	run: (sizes: [number, number][]) => Promise<void>,
): Promise<void> {
	const sizes: [number, number][] = [];
	const noop = new Proxy({}, { get: () => () => {}, set: () => true }) as object;
	class FakeCanvas {
		constructor(
			readonly width: number,
			readonly height: number,
		) {
			sizes.push([width, height]);
		}
		getContext() {
			return noop;
		}
		convertToBlob({ type }: { type: string }) {
			return Promise.resolve(
				new Blob([new Uint8Array(bytesOf(this.width, this.height))], { type: webp ? type : "image/png" }),
			);
		}
	}
	const g = globalThis as Record<string, unknown>;
	const saved = { OffscreenCanvas: g.OffscreenCanvas, Path2D: g.Path2D };
	g.OffscreenCanvas = FakeCanvas;
	g.Path2D = class {};
	return run(sizes).finally(() => {
		g.OffscreenCanvas = saved.OffscreenCanvas;
		g.Path2D = saved.Path2D;
	});
}

function bigBoard(count: number): Scene {
	const scene = createScene();
	scene.elements = Array.from({ length: count }, (_, i) =>
		shape(`s${i}`, { x: (i % 50) * 130, y: Math.floor(i / 50) * 90, label: { text: `n${i}` } }),
	);
	return scene;
}

describe("thumbnail of a board too big for a vector SVG", () => {
	const CAP = 250_000;
	const scene = bigBoard(2000);

	test("the vector export is over the cap, so the thumbnail is a raster in an SVG with the same box", async () => {
		const vector = exportSvg(scene, THUMBNAIL);
		expect(vector.length).toBeGreaterThan(CAP);
		await withFakeCanvas(
			() => 30_000,
			true,
			async (sizes) => {
				const svg = await mirror(scene).exportThumbnail(THUMBNAIL, CAP);
				expect(svg.length).toBeLessThanOrEqual(CAP);
				expect(svg).toMatch(/<image href="data:image\/webp;base64,[A-Za-z0-9+/=]+"/);
				expect(svg.match(/^<svg [^>]*>/)![0]).toBe(vector.match(/^<svg [^>]*>/)![0]);
				expect(svg).not.toContain("<path");
				expect(Math.max(...sizes[0]!)).toBe(640);
			},
		);
	});

	test("falls back to png where webp is not encoded", async () => {
		await withFakeCanvas(
			() => 30_000,
			false,
			async () => {
				expect(await mirror(scene).exportThumbnail(THUMBNAIL, CAP)).toContain('href="data:image/png;base64,');
			},
		);
	});

	test("draws a smaller raster when the first one does not fit", async () => {
		await withFakeCanvas(
			(w, h) => w * h,
			true,
			async (sizes) => {
				const svg = await mirror(scene).exportThumbnail(THUMBNAIL, CAP);
				expect(svg.length).toBeLessThanOrEqual(CAP);
				expect(sizes.length).toBeGreaterThan(1);
				expect(Math.max(...sizes.at(-1)!)).toBeLessThan(640);
			},
		);
	});

	test("rejects when no raster size fits", async () => {
		await withFakeCanvas(
			() => 1_000_000,
			true,
			async () => {
				await expect(mirror(scene).exportThumbnail(THUMBNAIL, CAP)).rejects.toThrow("does not fit");
			},
		);
	});

	test("a board whose SVG fits stays the plain SVG export", async () => {
		const small = board();
		expect(await mirror(small).exportThumbnail(THUMBNAIL, CAP)).toBe(exportSvg({ ...small, assets: {} }, THUMBNAIL));
	});
});
