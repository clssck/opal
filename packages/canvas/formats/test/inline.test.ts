import { describe, expect, test } from "bun:test";
import { type ImageElement, type Scene, DEFAULT_STYLE, createScene } from "@opal/canvas-model";
import { embedInSvg, extractFromSvg, fromExcalidraw, fromDrawio, inlineAssets, toDrawio, toExcalidraw } from "../src";

const PHOTO_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 250, 251, 252]);
const PHOTO_B64 = Buffer.from(PHOTO_BYTES).toString("base64");
const HASH = "a".repeat(64);
const SRC = `/api/boards/AAAAAAAAAAAAAAAA/assets/${HASH}`;

function sceneWithServerImage(): Scene {
	const scene = createScene();
	const image: ImageElement = {
		id: "img1",
		type: "image",
		assetId: "as1",
		x: 10,
		y: 20,
		w: 200,
		h: 100,
		angle: 0,
		style: { ...DEFAULT_STYLE },
		groupIds: [],
		locked: false,
		version: 1,
	};
	scene.elements.push(image);
	scene.assets.as1 = { id: "as1", mime: "image/png", src: SRC, hash: HASH, width: 4000, height: 2000 };
	return scene;
}

/** A fetch that serves the photo for known urls and counts requests. */
function fakeServer(): { fetch: (src: string) => Promise<Response>; calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		fetch: async (src) => {
			calls.push(src);
			return src === SRC
				? new Response(PHOTO_BYTES, { headers: { "content-type": "image/png" } })
				: new Response("nope", { status: 404 });
		},
	};
}

describe("inlineAssets", () => {
	test("fetches the bytes of a server image and stores them as a data URL", async () => {
		const server = fakeServer();
		const inlined = await inlineAssets(sceneWithServerImage(), server.fetch);
		expect(inlined.assets.as1?.data).toBe(`data:image/png;base64,${PHOTO_B64}`);
		expect(inlined.assets.as1?.src).toBeUndefined();
		expect(server.calls).toEqual([SRC]);
	});

	test("leaves a scene without server images untouched and fetches nothing", async () => {
		const scene = sceneWithServerImage();
		scene.assets.as1 = {
			id: "as1",
			mime: "image/png",
			data: `data:image/png;base64,${PHOTO_B64}`,
			width: 1,
			height: 1,
		};
		const server = fakeServer();
		expect(await inlineAssets(scene, server.fetch)).toBe(scene);
		expect(server.calls).toEqual([]);
	});

	test("fetches an image shared by several assets once", async () => {
		const scene = sceneWithServerImage();
		scene.assets.as2 = { ...scene.assets.as1!, id: "as2" };
		scene.elements.push({ ...scene.elements[0]!, id: "img2", assetId: "as2" } as ImageElement);
		const server = fakeServer();
		const inlined = await inlineAssets(scene, server.fetch);
		expect(inlined.assets.as2?.data).toBe(inlined.assets.as1?.data);
		expect(server.calls).toHaveLength(1);
	});

	test("neither fetches nor keeps a server asset no image element shows", async () => {
		const scene = sceneWithServerImage();
		const stale = "c".repeat(64);
		scene.assets.gone = {
			id: "gone",
			mime: "image/png",
			src: `/api/boards/AAAAAAAAAAAAAAAA/assets/${stale}`,
			hash: stale,
			width: 1,
			height: 1,
		};
		const server = fakeServer();
		const inlined = await inlineAssets(scene, server.fetch);
		expect(server.calls).toEqual([SRC]);
		expect(Object.keys(inlined.assets)).toEqual(["as1"]);
	});

	test("a scene whose only server asset is unused needs no fetch", async () => {
		const scene = sceneWithServerImage();
		scene.elements.length = 0;
		const server = fakeServer();
		expect(Object.keys((await inlineAssets(scene, server.fetch)).assets)).toEqual([]);
		expect(server.calls).toEqual([]);
	});

	test("fails loudly instead of exporting a picture-less file", async () => {
		const scene = sceneWithServerImage();
		scene.assets.as1 = {
			...scene.assets.as1!,
			src: `/api/boards/AAAAAAAAAAAAAAAA/assets/${"b".repeat(64)}`,
			hash: "b".repeat(64),
		};
		await expect(inlineAssets(scene, fakeServer().fetch)).rejects.toThrow("HTTP 404");
	});

	test("the Excalidraw export carries the image bytes, and re-importing returns them", async () => {
		const file = toExcalidraw(await inlineAssets(sceneWithServerImage(), fakeServer().fetch));
		expect(file.files.as1?.dataURL).toBe(`data:image/png;base64,${PHOTO_B64}`);
		const back = fromExcalidraw(JSON.stringify(file));
		expect(Object.values(back.assets)[0]?.data).toBe(`data:image/png;base64,${PHOTO_B64}`);
	});

	test("the draw.io export carries the image bytes", async () => {
		const xml = toDrawio(await inlineAssets(sceneWithServerImage(), fakeServer().fetch));
		expect(xml).toContain(`image=data:image/png,${PHOTO_B64}`);
		expect(Object.values(fromDrawio(xml).assets)[0]?.data).toBe(`data:image/png;base64,${PHOTO_B64}`);
	});

	test("the universal SVG embeds a self-contained Mewdraw scene", async () => {
		const scene = await inlineAssets(sceneWithServerImage(), fakeServer().fetch);
		const svg = embedInSvg('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>', {
			mewdraw: scene,
			excalidraw: toExcalidraw(scene),
			drawio: toDrawio(scene),
		});
		const payload = extractFromSvg(svg)?.mewdraw as Scene | undefined;
		expect(payload?.assets.as1?.data).toBe(`data:image/png;base64,${PHOTO_B64}`);
	});

	test("exporting a scene whose images were not inlined is an error, not a silent drop", () => {
		expect(() => toExcalidraw(sceneWithServerImage())).toThrow("inlineAssets");
		expect(() => toDrawio(sceneWithServerImage())).toThrow("inlineAssets");
	});
});
