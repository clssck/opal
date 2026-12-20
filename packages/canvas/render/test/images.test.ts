import { afterEach, describe, expect, test } from "bun:test";
import type { Asset } from "@opal/canvas-model";
import { ImageStore, setImageFetcher } from "../src";

const asset = (id: string): Asset => ({
	id,
	mime: "image/png",
	src: `/api/boards/AAAAAAAAAAAAAAAA/assets/${id.repeat(64).slice(0, 64)}`,
	hash: id.repeat(64).slice(0, 64),
	width: 4,
	height: 4,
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
});
