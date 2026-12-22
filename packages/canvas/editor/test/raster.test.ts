import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { prepareRaster, type RasterMime } from "../src/raster";

interface FakeBitmap {
	width: number;
	height: number;
	close(): void;
}

const globals = globalThis as Record<string, unknown>;
const realCreateImageBitmap = globalThis.createImageBitmap;
const realOffscreenCanvas = globals.OffscreenCanvas;
let naturalWidth = 640;
let naturalHeight = 480;
let decodeOptions: (ImageBitmapOptions | undefined)[] = [];

function bitmap(width: number, height: number): FakeBitmap {
	return { width, height, close() {} };
}

function png(width: number, height: number): Blob {
	const bytes = new Uint8Array(24);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	new DataView(bytes.buffer).setUint32(8, 13);
	bytes.set([0x49, 0x48, 0x44, 0x52], 12);
	new DataView(bytes.buffer).setUint32(16, width);
	new DataView(bytes.buffer).setUint32(20, height);
	return new Blob([bytes], { type: "image/png" });
}

function jpeg(width: number, height: number): Blob {
	const bytes = new Uint8Array([
		0xff,
		0xd8,
		0xff,
		0xc0,
		0,
		11,
		8,
		height >> 8,
		height,
		width >> 8,
		width,
		1,
		1,
		0x11,
		0,
		0xff,
		0xd9,
	]);
	return new Blob([bytes], { type: "image/jpeg" });
}

function gif(width: number, height: number): Blob {
	const bytes = new Uint8Array(28);
	bytes.set(new TextEncoder().encode("GIF89a"));
	const view = new DataView(bytes.buffer);
	view.setUint16(6, width, true);
	view.setUint16(8, height, true);
	bytes[13] = 0x2c;
	view.setUint16(18, width, true);
	view.setUint16(20, height, true);
	bytes.set([2, 1, 0, 0, 0x3b], 23);
	return new Blob([bytes], { type: "image/gif" });
}

function webp(width: number, height: number): Blob {
	const bytes = new Uint8Array(30);
	bytes.set(new TextEncoder().encode("RIFF"));
	const view = new DataView(bytes.buffer);
	view.setUint32(4, 22, true);
	bytes.set(new TextEncoder().encode("WEBPVP8 "), 8);
	view.setUint32(16, 10, true);
	bytes.set([0x9d, 0x01, 0x2a], 23);
	view.setUint16(26, width, true);
	view.setUint16(28, height, true);
	return new Blob([bytes], { type: "image/webp" });
}

beforeEach(() => {
	naturalWidth = 640;
	naturalHeight = 480;
	decodeOptions = [];
	globalThis.createImageBitmap = (async (_source: Blob, options?: ImageBitmapOptions) => {
		decodeOptions.push(options);
		return bitmap(options?.resizeWidth ?? naturalWidth, options?.resizeHeight ?? naturalHeight);
	}) as unknown as typeof createImageBitmap;
	class FakeCanvas {
		constructor(
			readonly width: number,
			readonly height: number,
		) {}
		getContext() {
			return new Proxy({}, { get: () => () => {}, set: () => true });
		}
		convertToBlob({ type }: { type: string }) {
			return Promise.resolve(new Blob(["encoded"], { type }));
		}
	}
	globals.OffscreenCanvas = FakeCanvas;
});

afterEach(() => {
	globalThis.createImageBitmap = realCreateImageBitmap;
	globals.OffscreenCanvas = realOffscreenCanvas;
});

describe("raster import limits", () => {
	for (const [mime, file] of [
		["image/png", png(20_000, 20_000)],
		["image/jpeg", jpeg(20_000, 20_000)],
		["image/gif", gif(20_000, 20_000)],
		["image/webp", webp(16_383, 16_383)],
	] as const satisfies readonly (readonly [RasterMime, Blob])[]) {
		test(`rejects oversized ${mime} dimensions before decoding`, async () => {
			await expect(prepareRaster(file, mime)).rejects.toThrow("Image dimensions are too large");
			expect(decodeOptions).toEqual([]);
		});
	}

	test("rejects bytes whose signature does not match their declared image type", async () => {
		await expect(prepareRaster(png(640, 480), "image/jpeg")).rejects.toThrow("Invalid or unsupported image data");
		expect(decodeOptions).toEqual([]);
	});

	test("keeps the existing 4K rejection for otherwise bounded GIF images", async () => {
		await expect(prepareRaster(gif(5000, 100), "image/gif")).rejects.toThrow("GIF images can be at most 4096 pixels");
		expect(decodeOptions).toEqual([]);
	});

	test("keeps an ordinary image and its intrinsic dimensions", async () => {
		const file = png(640, 480);
		const result = await prepareRaster(file, "image/png");
		expect(result).toMatchObject({ blob: file, mime: "image/png", width: 640, height: 480 });
		expect(decodeOptions).toEqual([undefined]);
	});

	test("requests bounded decode dimensions while preserving a large image's aspect ratio", async () => {
		naturalWidth = 6000;
		naturalHeight = 3000;
		const result = await prepareRaster(jpeg(6000, 3000), "image/jpeg");
		expect(decodeOptions).toEqual([{ resizeWidth: 4096, resizeHeight: 2048, resizeQuality: "high" }]);
		expect(result).toMatchObject({ mime: "image/jpeg", width: 4096, height: 2048 });
	});

	test("serializes decoder allocations across simultaneous imports", async () => {
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let calls = 0;
		let active = 0;
		let peak = 0;
		globalThis.createImageBitmap = (async () => {
			calls++;
			active++;
			peak = Math.max(peak, active);
			if (calls === 1) {
				started.resolve();
				await release.promise;
			}
			active--;
			return bitmap(640, 480);
		}) as unknown as typeof createImageBitmap;

		const first = prepareRaster(png(640, 480), "image/png");
		await started.promise;
		const second = prepareRaster(png(640, 480), "image/png");
		try {
			await Promise.resolve();
			expect(calls).toBe(1);
		} finally {
			release.resolve();
		}
		await Promise.all([first, second]);
		expect(peak).toBe(1);
	});
});
