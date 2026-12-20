/** One entry point that accepts any supported file and returns a scene. */
import { DEFAULT_STYLE, type Element, type Scene, createScene, newId, sceneBounds } from "@opal/canvas-model";
import { fromMewdraw } from "./mewdraw/import";
import { detectFormat } from "./detect";
import { extractFromPng, extractFromSvg } from "./embed";
import { fromDrawio } from "./drawio/import";
import { fromExcalidraw } from "./excalidraw/import";
import { fromExcalidrawLibrary } from "./excalidraw/library";
import { assetFromBytes } from "./util/image";
import { utf8Decode, utf8Encode } from "./util/bytes";

function textOf(input: string | Uint8Array): string {
	return typeof input === "string" ? input : utf8Decode(input);
}

/** Prefix every id of a scene so several scenes can share one canvas without collisions. */
function prefixed(scene: Scene, prefix: string): Scene {
	const p = (id: string) => `${prefix}${id}`;
	const assets: Scene["assets"] = {};
	for (const [id, a] of Object.entries(scene.assets)) assets[p(id)] = { ...a, id: p(a.id) };
	const elements = scene.elements.map((el): Element => {
		const base = {
			...el,
			id: p(el.id),
			groupIds: el.groupIds.map(p),
			...(el.frameId ? { frameId: p(el.frameId) } : {}),
		};
		if (base.type === "connector") {
			const start = base.start ? { ...base.start, elementId: p(base.start.elementId) } : undefined;
			const end = base.end ? { ...base.end, elementId: p(base.end.elementId) } : undefined;
			return { ...base, ...(start ? { start } : {}), ...(end ? { end } : {}) };
		}
		if (base.type === "image") return { ...base, assetId: p(base.assetId) };
		return base;
	});
	return { ...scene, elements, assets };
}

/** Lay several scenes out left to right in rows of at most `perRow`, 48 units apart. */
function gridOf(scenes: readonly Scene[], perRow = 6): Scene {
	const out = createScene();
	let x = 0;
	let y = 0;
	let rowHeight = 0;
	scenes.forEach((scene, i) => {
		const s = prefixed(scene, `${i}:`);
		const b = sceneBounds(s.elements);
		if (!b) return;
		if (i > 0 && i % perRow === 0) {
			x = 0;
			y += rowHeight + 48;
			rowHeight = 0;
		}
		const dx = x - b.x;
		const dy = y - b.y;
		for (const el of s.elements) out.elements.push({ ...el, x: el.x + dx, y: el.y + dy });
		Object.assign(out.assets, s.assets);
		x += b.w + 48;
		rowHeight = Math.max(rowHeight, b.h);
	});
	return out;
}

function pngSize(bytes: Uint8Array): { width: number; height: number } {
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return { width: v.getUint32(16), height: v.getUint32(20) };
}

/** A plain picture becomes a scene with one image element at its natural size. Callers should sanitise untrusted SVG (assets.normalizeUserSvg) before rendering it. */
function imageScene(bytes: Uint8Array, mime: "image/svg+xml" | "image/png"): Scene {
	const asset = assetFromBytes(
		newId(),
		mime,
		bytes,
		mime === "image/png" ? pngSize(bytes) : { width: 256, height: 256 },
	);
	if (!asset) throw new Error("Unsupported image");
	const scene = createScene();
	scene.assets[asset.id] = asset;
	scene.elements.push({
		id: newId(),
		type: "image",
		x: 0,
		y: 0,
		w: asset.width,
		h: asset.height,
		angle: 0,
		style: { ...DEFAULT_STYLE },
		groupIds: [],
		locked: false,
		version: 1,
		assetId: asset.id,
	});
	return scene;
}

export async function importAny(input: string | Uint8Array): Promise<Scene> {
	const format = detectFormat(input);
	const bytes = typeof input === "string" ? utf8Encode(input) : input;
	switch (format) {
		case "mewdraw":
			return fromMewdraw(textOf(input));
		case "excalidraw":
		case "excalidraw-clipboard":
			return fromExcalidraw(textOf(input));
		case "excalidrawlib":
			return gridOf(fromExcalidrawLibrary(textOf(input)).items);
		case "drawio":
			return fromDrawio(textOf(input));
		case "mermaid": {
			// Dynamic on purpose: the Mermaid importer pulls in dagre (~100 KB), which must stay out of the main bundle.
			const { fromMermaid } = await import("./mermaid/import");
			return fromMermaid(textOf(input));
		}
		case "mewdraw-svg":
		case "excalidraw-svg":
		case "drawio-svg":
		case "mewdraw-png":
		case "excalidraw-png":
		case "drawio-png": {
			const found = format.endsWith("svg") ? extractFromSvg(textOf(input)) : extractFromPng(bytes);
			if (found.mewdraw) return found.mewdraw;
			if (found.excalidraw) return fromExcalidraw(found.excalidraw);
			if (found.drawio) return fromDrawio(found.drawio);
			throw new Error("File contains no diagram data");
		}
		case "svg":
			return imageScene(bytes, "image/svg+xml");
		case "png":
			return imageScene(bytes, "image/png");
		default:
			throw new Error("Unrecognised file format");
	}
}
