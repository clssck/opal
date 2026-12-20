import {
	isSafeLink,
	newId,
	type Asset,
	type Element,
	type Id,
	type InlineAsset,
	type Scene,
	type Vec2,
} from "@opal/canvas-model";
import { sanitizeSvg } from "@opal/canvas-assets/svg";
import { prepareRaster } from "./raster";
import { createText } from "./ops";
import type { Defaults } from "./store";

/** Clipboard payloads and element cloning (copy, paste, duplicate). */

export const CLIPBOARD_TYPE = "mewdraw/clipboard";

export interface ClipboardPayload {
	type: typeof CLIPBOARD_TYPE;
	version: 1;
	elements: Element[];
	/** Only the assets referenced by `elements`. */
	assets: Record<Id, Asset>;
}

/** Serialise `ids` (plus nothing else) with the assets they reference. */
export function serializeSelection(scene: Scene, ids: ReadonlySet<Id>): string {
	const elements = scene.elements.filter((e) => ids.has(e.id));
	const assets: Record<Id, Asset> = {};
	for (const e of elements) {
		if (e.type === "image" && scene.assets[e.assetId]) assets[e.assetId] = scene.assets[e.assetId]!;
	}
	const payload: ClipboardPayload = { type: CLIPBOARD_TYPE, version: 1, elements, assets };
	return JSON.stringify(payload);
}

const ELEMENT_TYPES: readonly string[] = ["shape", "text", "connector", "freedraw", "image", "frame", "table"];

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

function isElement(v: unknown): v is Element {
	return (
		isRecord(v) &&
		typeof v.id === "string" &&
		typeof v.type === "string" &&
		ELEMENT_TYPES.includes(v.type) &&
		[v.x, v.y, v.w, v.h, v.angle].every((n) => typeof n === "number" && Number.isFinite(n)) &&
		isRecord(v.style) &&
		Array.isArray(v.groupIds) &&
		((v.type !== "connector" && v.type !== "freedraw") || Array.isArray(v.points))
	);
}

/** An asset carries its bytes inline or points at the server copy (`src` + `hash`). */
function isAsset(v: unknown): v is Asset {
	return (
		isRecord(v) &&
		typeof v.id === "string" &&
		typeof v.mime === "string" &&
		(typeof v.data === "string" || (typeof v.src === "string" && typeof v.hash === "string")) &&
		typeof v.width === "number" &&
		typeof v.height === "number"
	);
}

/** Pasted text is untrusted: an element whose link is not an acceptable one loses the link instead of carrying it into the board. */
function withSafeLink(el: Element): Element {
	if (el.link === undefined || (typeof el.link === "string" && isSafeLink(el.link))) return el;
	const { link: _dropped, ...rest } = el;
	return rest as Element;
}

/** Parse clipboard text; null when it is not a Mewdraw payload. Malformed elements are dropped. */
export function parseClipboard(text: string): ClipboardPayload | null {
	if (!text.startsWith("{")) return null;
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return null;
	}
	if (!isRecord(data) || data.type !== CLIPBOARD_TYPE || !Array.isArray(data.elements)) return null;
	const assets: Record<Id, Asset> = {};
	if (isRecord(data.assets)) {
		for (const a of Object.values(data.assets)) if (isAsset(a)) assets[a.id] = a;
	}
	return { type: CLIPBOARD_TYPE, version: 1, elements: data.elements.filter(isElement).map(withSafeLink), assets };
}

/**
 * Clone elements with fresh ids, translated by (dx, dy). Group, frame and binding references that
 * point inside the cloned set are remapped; references to elements outside it are dropped, so a
 * pasted connector never stays attached to the original shapes.
 */
export function cloneElements(elements: readonly Element[], dx: number, dy: number): Element[] {
	const ids = new Map<Id, Id>(elements.map((e) => [e.id, newId()]));
	const groups = new Map<Id, Id>();
	const group = (g: Id) => {
		let n = groups.get(g);
		if (!n) groups.set(g, (n = newId()));
		return n;
	};
	return elements.map((e) => {
		const copy: Element = {
			...e,
			id: ids.get(e.id)!,
			x: e.x + dx,
			y: e.y + dy,
			groupIds: e.groupIds.map(group),
			frameId: e.frameId ? ids.get(e.frameId) : undefined,
			version: 1,
		};
		if (copy.type === "connector" && e.type === "connector") {
			copy.start =
				e.start && ids.has(e.start.elementId) ? { ...e.start, elementId: ids.get(e.start.elementId)! } : undefined;
			copy.end = e.end && ids.has(e.end.elementId) ? { ...e.end, elementId: ids.get(e.end.elementId)! } : undefined;
		}
		return copy;
	});
}

/** Paste a payload so its top-left lands at `at`; returns the new elements and the assets to merge. */
export function pastePayload(payload: ClipboardPayload, at: Vec2): { elements: Element[]; assets: Record<Id, Asset> } {
	let minX = Infinity;
	let minY = Infinity;
	for (const e of payload.elements) {
		const bx = e.type === "connector" || e.type === "freedraw" ? e.x + Math.min(...e.points.map((p) => p[0])) : e.x;
		const by = e.type === "connector" || e.type === "freedraw" ? e.y + Math.min(...e.points.map((p) => p[1])) : e.y;
		minX = Math.min(minX, bx);
		minY = Math.min(minY, by);
	}
	if (minX === Infinity) return { elements: [], assets: {} };
	return { elements: cloneElements(payload.elements, at[0] - minX, at[1] - minY), assets: payload.assets };
}

/** A text element for pasted plain text, top-left at `at`. */
export function pasteText(text: string, at: Vec2, d: Defaults): Element {
	return createText(at[0], at[1], text, d);
}

/** Side a freshly inserted image starts at on the canvas, in scene units; the asset itself keeps its pixels. */
const INITIAL_IMAGE_SIDE = 480;

function fit(w: number, h: number): { w: number; h: number } {
	const k = Math.min(1, INITIAL_IMAGE_SIDE / Math.max(w, h));
	return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

function readAsDataUrl(file: Blob): Promise<string> {
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	const r = new FileReader();
	r.onload = () => resolve(r.result as string);
	r.onerror = () => reject(r.error ?? new Error("Could not read file"));
	r.readAsDataURL(file);
	return promise;
}

export interface ImportedImage {
	asset: InlineAsset;
	/** Initial on-canvas size, scaled down so large files do not swamp the view. */
	w: number;
	h: number;
}

/** Svg size from its (sanitised) root: viewBox first, then width/height attributes. */
function svgSize(svg: string): { w: number; h: number } {
	const vb = /viewBox\s*=\s*"([^"]+)"/
		.exec(svg)?.[1]
		?.trim()
		.split(/[\s,]+/)
		.map(Number);
	if (vb && vb.length === 4 && vb[2]! > 0 && vb[3]! > 0) return { w: vb[2]!, h: vb[3]! };
	const w = Number(/\swidth\s*=\s*"([\d.]+)/.exec(svg)?.[1]);
	const h = Number(/\sheight\s*=\s*"([\d.]+)/.exec(svg)?.[1]);
	return w > 0 && h > 0 ? { w, h } : { w: 100, h: 100 };
}

/** Turn a dropped/pasted SVG or raster file into an asset; SVG is sanitised first. */
export async function importImageFile(file: Blob): Promise<ImportedImage> {
	const id = newId();
	if (file.type === "image/svg+xml") {
		const svg = sanitizeSvg(await file.text());
		const size = svgSize(svg);
		return {
			asset: { id, mime: "image/svg+xml", data: svg, width: Math.round(size.w), height: Math.round(size.h) },
			...fit(size.w, size.h),
		};
	}
	const mime = file.type;
	if (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp" && mime !== "image/gif")
		throw new Error(`Unsupported image type: ${mime || "unknown"}`);
	// Stored at full resolution up to 4K (so it stays sharp when zoomed in); `fit` only picks the starting size on the canvas.
	const raster = await prepareRaster(file, mime);
	const data = await readAsDataUrl(raster.blob);
	return {
		asset: {
			id,
			mime: raster.mime,
			data,
			...(raster.hash ? { hash: raster.hash } : {}),
			width: raster.width,
			height: raster.height,
		},
		...fit(raster.width, raster.height),
	};
}
