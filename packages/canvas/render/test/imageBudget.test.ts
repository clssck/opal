import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Asset } from "@opal/canvas-model";
import { ImageStore, setImageFetcher, StaticEngine, type Ctx2D, type RenderRequest, type StaticBackend } from "../src";
import { paintOps } from "../src/paint";
import type { Drawable } from "../src/types";

const MB = 1_000_000;
const realCreateImageBitmap = globalThis.createImageBitmap;

interface FakeBitmap {
	width: number;
	height: number;
	closed: boolean;
	close(): void;
}

let created: FakeBitmap[] = [];
let resizes: (ImageBitmapOptions | undefined)[] = [];

function bitmap(width: number, height: number): FakeBitmap {
	const b: FakeBitmap = {
		width,
		height,
		closed: false,
		close() {
			b.closed = true;
		},
	};
	return b;
}

/** Each stored blob says its own size ("WxH"); a resize option scales the long side to the requested one. */
beforeEach(() => {
	created = [];
	resizes = [];
	setImageFetcher(async (src) => new Blob([src.split("#")[1]!]));
	globalThis.createImageBitmap = (async (source: Blob, options?: ImageBitmapOptions) => {
		resizes.push(options);
		const [w, h] = (await source.text()).split("x").map(Number) as [number, number];
		const side = options?.resizeWidth ?? options?.resizeHeight;
		const k = side ? side / Math.max(w, h) : 1;
		const b = bitmap(Math.round(w * k), Math.round(h * k));
		created.push(b);
		return b;
	}) as unknown as typeof createImageBitmap;
});

afterEach(() => {
	setImageFetcher(null);
	globalThis.createImageBitmap = realCreateImageBitmap;
});

const asset = (id: string, width = 1000, height = 1000): Asset => ({
	id,
	mime: "image/png",
	src: `/assets/${id}#${width}x${height}`,
	hash: id,
	width,
	height,
});
const table = (...assets: Asset[]) => Object.fromEntries(assets.map((a) => [a.id, a]));

describe("ImageStore memory budget", () => {
	test("stays within the budget after loading many images, and closes every bitmap it evicted", async () => {
		const dropped: string[] = [];
		const store = new ImageStore(undefined, { budgetBytes: 20 * MB, onDrop: (id) => dropped.push(id) });
		const assets = Array.from({ length: 12 }, (_, i) => asset(`img${i}`));
		store.sync(table(...assets), new Set(assets.map((a) => a.id)));
		await store.ready();

		expect(created.length).toBe(12);
		expect(store.decodedBytes).toBeLessThanOrEqual(20 * MB);
		const resident = new Set([...store.bitmaps()].map(([, b]) => b));
		expect(resident.size).toBe(5);
		const live = created.filter((b) => !b.closed);
		expect(live.length).toBe(resident.size);
		for (const b of live) expect(resident.has(b as unknown as ImageBitmap)).toBe(true);
		expect(dropped.length).toBe(7);
	});

	test("images on screen are not evicted even over budget; once off screen and past the pin window they go", async () => {
		const realNow = performance.now.bind(performance);
		let now = 10_000;
		performance.now = () => now;
		try {
			const store = new ImageStore(undefined, { budgetBytes: 4 * MB });
			store.sync(table(asset("a"), asset("b")), new Set(["a", "b"]));
			store.drawn([
				["a", 1000],
				["b", 1000],
			]);
			await store.ready();
			store.drawn([
				["a", 1000],
				["b", 1000],
			]);
			expect(created.filter((b) => b.closed)).toEqual([]);

			store.drawn([["a", 1000]]);
			expect(created.filter((b) => b.closed)).toEqual([]);
			now += 2000;
			store.drawn([["a", 1000]]);
			expect(created.filter((b) => b.closed).length).toBe(1);
			expect(store.decodedBytes).toBeLessThanOrEqual(4 * MB);
			expect(store.get("b")).toBeUndefined();
		} finally {
			performance.now = realNow;
		}
	});

	test("a picture drawn after it was evicted is decoded again and then drawn", async () => {
		const ready: ImageBitmap[] = [];
		const store = new ImageStore((_, b) => ready.push(b), { budgetBytes: 8 * MB });
		const assets = [asset("a"), asset("b"), asset("c")];
		store.sync(table(...assets), new Set(["a", "b", "c"]));
		await store.ready();
		expect(created.length).toBe(3);

		const resident = new Set([...store.bitmaps()].map(([id]) => id));
		const evicted = ["a", "b", "c"].find((id) => !resident.has(id))!;
		expect(created.filter((b) => b.closed).length).toBe(1);

		const drawn: unknown[] = [];
		let placeholders = 0;
		const ctx = {
			getTransform: () => ({ a: 1, b: 0 }),
			drawImage: (img: unknown) => drawn.push(img),
			strokeRect: () => placeholders++,
			setLineDash() {},
		} as unknown as Ctx2D;
		const drawable: Drawable = {
			ops: [{ kind: "image", assetId: evicted, x: 0, y: 0, w: 100, h: 100 }],
			bounds: { x: 0, y: 0, w: 100, h: 100 },
			usesImages: true,
			costly: false,
		};
		const env = { background: "#fff", images: store };

		paintOps(ctx, drawable, env);
		expect(drawn).toEqual([]);
		expect(placeholders).toBe(1);

		await store.ready();
		expect(created.length).toBe(4);
		expect(ready.at(-1)).toBe(created[3] as unknown as ImageBitmap);

		paintOps(ctx, drawable, env);
		expect(drawn).toEqual([created[3]]);
		expect(store.decodedBytes).toBeLessThanOrEqual(8 * MB);
	});

	test("decodes at the size drawn: smaller than the picture at first, sharper when a draw needs more", async () => {
		const store = new ImageStore();
		store.sync(table(asset("a", 4000, 2000)), new Set(["a"]));
		await store.ready();
		expect(resizes).toEqual([{ resizeWidth: 1024, resizeQuality: "high" }]);
		expect(created[0]).toMatchObject({ width: 1024, height: 512 });

		store.get("a", 900);
		await store.ready();
		expect(created.length).toBe(1);

		store.get("a", 3000);
		await store.ready();
		expect(resizes[1]).toBeUndefined();
		expect(created[1]).toMatchObject({ width: 4000, height: 2000 });
		expect(created[0]!.closed).toBe(true);
		expect(store.decodedBytes).toBe(4000 * 2000 * 4);
	});

	test("an evicted image comes back at the size of the last frame that drew it", async () => {
		const realNow = performance.now.bind(performance);
		let now = 10_000;
		performance.now = () => now;
		try {
			const store = new ImageStore(undefined, { budgetBytes: 1.5 * MB });
			store.sync(table(asset("a", 4000, 4000), asset("b", 4000, 4000)), new Set(["a", "b"]));
			store.drawn([
				["a", 300],
				["b", 300],
			]);
			await store.ready();
			expect(created.map((b) => b.width)).toEqual([512, 512]);

			// `a` leaves the screen and, once its pin has expired, is evicted by the budget.
			now += 1500;
			store.drawn([["b", 300]]);
			expect(created[0]!.closed).toBe(true);

			store.drawn([
				["a", 300],
				["b", 300],
			]);
			await store.ready();
			expect(created.length).toBe(3);
			expect(created.at(-1)).toMatchObject({ width: 512, height: 512 });
		} finally {
			performance.now = realNow;
		}
	});

	test("over budget with everything on screen, a picture zoomed in on and then out again is decoded smaller", async () => {
		const store = new ImageStore(undefined, { budgetBytes: 4 * MB });
		store.sync(table(asset("a", 4000, 4000), asset("b", 4000, 4000)), new Set(["a", "b"]));
		store.drawn([
			["a", 4000],
			["b", 256],
		]);
		await store.ready();
		expect(created[0]).toMatchObject({ width: 4000, height: 4000 });
		expect(store.decodedBytes).toBeGreaterThan(4 * MB);

		store.drawn([
			["a", 300],
			["b", 256],
		]);
		await store.ready();
		expect(created[0]!.closed).toBe(true);
		expect(created.at(-1)).toMatchObject({ width: 512, height: 512 });
		expect(store.decodedBytes).toBeLessThanOrEqual(4 * MB);
		expect(created.length).toBe(3);

		store.drawn([
			["a", 300],
			["b", 256],
		]);
		await store.ready();
		expect(created.length).toBe(3);
	});

	test("within the budget nothing is decoded smaller, so zooming out and in again costs no decode", async () => {
		const store = new ImageStore();
		store.sync(table(asset("a", 4000, 4000)), new Set(["a"]));
		store.drawn([["a", 4000]]);
		await store.ready();
		store.drawn([["a", 300]]);
		await store.ready();
		expect(created.length).toBe(1);
	});

	test("an idle board over budget only because of pins trims once they expire, without a frame", async () => {
		const realNow = performance.now.bind(performance);
		const realSetTimeout = globalThis.setTimeout;
		let now = 10_000;
		const timers: (() => void)[] = [];
		performance.now = () => now;
		globalThis.setTimeout = ((fn: () => void) => timers.push(fn)) as unknown as typeof setTimeout;
		try {
			const store = new ImageStore(undefined, { budgetBytes: 4 * MB });
			store.sync(table(asset("a"), asset("b")), new Set(["a", "b"]));
			store.drawn([
				["a", 1000],
				["b", 1000],
			]);
			await store.ready();
			store.drawn([["a", 1000]]);
			expect(store.decodedBytes).toBe(8 * MB);
			expect(timers.length).toBe(1);

			now += 1500;
			timers.shift()!();
			expect(store.decodedBytes).toBeLessThanOrEqual(4 * MB);
			expect(created.filter((b) => b.closed).length).toBe(1);
		} finally {
			performance.now = realNow;
			globalThis.setTimeout = realSetTimeout;
		}
	});

	test("forgetting an asset closes its bitmap and drops it from the mirror", async () => {
		const dropped: string[] = [];
		const store = new ImageStore(undefined, { onDrop: (id) => dropped.push(id) });
		store.sync(table(asset("a")), new Set(["a"]));
		await store.ready();
		store.sync({}, new Set());
		expect(created[0]!.closed).toBe(true);
		expect(dropped).toEqual(["a"]);
		expect(store.decodedBytes).toBe(0);
	});
});

describe("StaticEngine images", () => {
	const req: RenderRequest = { rev: 1, viewport: { x: 0, y: 0, zoom: 1 }, width: 10, height: 10, dpr: 1, live: [] };
	const backend = (draw: StaticBackend["draw"]): StaticBackend => ({
		name: "none",
		surface: undefined as never,
		draw,
		dispose() {},
	});

	test("reports the pictures a frame drew with their sizes, missing ones included", () => {
		const engine = new StaticEngine(
			backend((frame) => {
				frame.env.images.get("a", 120);
				frame.env.images.get("a", 80);
				frame.env.images.get("gone", 10);
			}),
		);
		engine.setImage("a", bitmap(4, 4) as unknown as ImageBitmap);
		expect(engine.render(req).images).toEqual([
			["a", 120],
			["gone", 10],
		]);
		expect(engine.render({ ...req, rev: 2 }).images.length).toBe(2);
	});

	test("an engine that owns its images closes the ones it replaces or drops; one that shares them leaves them open", () => {
		for (const owns of [true, false]) {
			const engine = new StaticEngine(
				backend(() => {}),
				owns,
			);
			const [first, second, third] = [bitmap(1, 1), bitmap(1, 1), bitmap(1, 1)];
			engine.setImage("a", first as unknown as ImageBitmap);
			engine.setImage("a", second as unknown as ImageBitmap);
			expect(first.closed).toBe(owns);
			engine.dropImage("a");
			expect(second.closed).toBe(owns);
			engine.setImage("b", third as unknown as ImageBitmap);
			engine.dispose();
			expect(third.closed).toBe(owns);
		}
	});
});
