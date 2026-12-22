import { afterEach, describe, expect, test } from "bun:test";
import type { Asset } from "@opal/canvas-model";
import { ImageStore, setImageFetcher } from "../src";

const asset = (id: string, width = 4, height = 4): Asset => ({
	id,
	mime: "image/png",
	src: `/api/boards/AAAAAAAAAAAAAAAA/assets/${id.repeat(64).slice(0, 64)}`,
	hash: id.repeat(64).slice(0, 64),
	width,
	height,
});
const realCreateImageBitmap = globalThis.createImageBitmap;

afterEach(() => {
	setImageFetcher(null);
	globalThis.createImageBitmap = realCreateImageBitmap;
});

function stub(): string[] {
	const requested: string[] = [];
	setImageFetcher(async (src) => {
		requested.push(src);
		return new Blob([new Uint8Array([1])], { type: "image/png" });
	});
	globalThis.createImageBitmap = (async () => ({
		close() {},
		width: 4,
		height: 4,
	})) as unknown as typeof createImageBitmap;
	return requested;
}

describe("ImageStore.sync", () => {
	test("decodes the exact inline raster bytes without a network or data URL request", async () => {
		const fetch = globalThis.fetch;
		const calls: unknown[] = [];
		Reflect.set(globalThis, "fetch", (url: unknown) => {
			calls.push(url);
			throw new Error("blocked by CSP");
		});
		const store = new ImageStore();
		let image: Blob | undefined;
		globalThis.createImageBitmap = (async (input: Blob) => {
			image = input;
			return { width: 4, height: 4, close() {} };
		}) as unknown as typeof createImageBitmap;
		try {
			store.sync(
				{ a: { id: "a", mime: "image/png", data: "data:image/png;base64,iVBORw0KGgo=", width: 4, height: 4 } },
				new Set(["a"]),
			);
			await store.ready();
			expect(calls).toEqual([]);
			expect(image?.type).toBe("image/png");
			expect(new Uint8Array(await image!.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
		} finally {
			globalThis.fetch = fetch;
			store.dispose();
		}
	});

	test("requests only the assets an image element shows", async () => {
		const requested = stub();
		const store = new ImageStore();
		store.sync({ a: asset("a"), b: asset("b") }, new Set(["a"]));
		await store.ready();
		expect(requested).toEqual([asset("a").src!]);
		expect(store.get("a")).toBeDefined();
		expect(store.get("b")).toBeUndefined();
	});

	test("an asset that becomes shown later is requested then, and one no longer shown is forgotten", async () => {
		const requested = stub();
		const store = new ImageStore();
		const assets = { a: asset("a"), b: asset("b") };
		store.sync(assets, new Set(["a"]));
		await store.ready();
		store.sync(assets, new Set(["b"]));
		await store.ready();
		expect(requested).toEqual([asset("a").src!, asset("b").src!]);
		expect(store.get("a")).toBeUndefined();
		expect(store.get("b")).toBeDefined();
	});

	test("limits concurrent decodes and prioritizes an on-screen queued asset", async () => {
		const started: string[] = [];
		const blocked = new Map<string, (blob: Blob) => void>();
		const fifth = Promise.withResolvers<void>();
		let hold = true;
		setImageFetcher((src) => {
			started.push(src);
			if (started.length === 5) fifth.resolve();
			if (!hold) return Promise.resolve(new Blob([new Uint8Array([1])], { type: "image/png" }));
			const download = Promise.withResolvers<Blob>();
			blocked.set(src, download.resolve);
			return download.promise;
		});
		globalThis.createImageBitmap = (async () => ({
			close() {},
			width: 1000,
			height: 1000,
		})) as unknown as typeof createImageBitmap;
		const store = new ImageStore();
		const assets = Object.fromEntries(
			["a", "b", "c", "d", "e", "f"].map((id) => [id, asset(id, 1000, 1000)]),
		);
		store.sync(assets, new Set(Object.keys(assets)));

		expect(started).toEqual([asset("a").src, asset("b").src, asset("c").src, asset("d").src]);
		store.drawn([["f", 100]]);
		blocked.get(started[0]!)!(new Blob([new Uint8Array([1])], { type: "image/png" }));
		await fifth.promise;
		expect(started[4]).toBe(asset("f").src);

		hold = false;
		for (const release of blocked.values()) release(new Blob([new Uint8Array([1])], { type: "image/png" }));
		await store.ready();
		expect(started).toHaveLength(6);
		store.dispose();
	});

	test("reserves the bitmap budget before starting decodes", async () => {
		const started: string[] = [];
		const blocked: ((blob: Blob) => void)[] = [];
		let hold = true;
		setImageFetcher((src) => {
			started.push(src);
			if (!hold) return Promise.resolve(new Blob([new Uint8Array([1])], { type: "image/png" }));
			const download = Promise.withResolvers<Blob>();
			blocked.push(download.resolve);
			return download.promise;
		});
		globalThis.createImageBitmap = (async () => ({
			close() {},
			width: 1000,
			height: 1000,
		})) as unknown as typeof createImageBitmap;
		const store = new ImageStore(undefined, { budgetBytes: 8_000_000 });
		const assets = Object.fromEntries(["a", "b", "c"].map((id) => [id, asset(id, 1000, 1000)]));
		store.sync(assets, new Set(Object.keys(assets)));

		expect(started).toHaveLength(2);
		hold = false;
		for (const release of blocked) release(new Blob([new Uint8Array([1])], { type: "image/png" }));
		await store.ready();
		expect(started).toHaveLength(3);
		store.dispose();
	});
});
