import type { Asset, Box, Element, FrameElement, Scene } from "@opal/canvas-model";
import { embeddedFontCss, elementUsesHandFont } from "./fonts";
import { layoutExport, type ExportLayout, type ExportOptions } from "./exportCommon";
import { localTransform } from "./geometry";
import { tintSvg } from "./palette";
import { baselineY, FONT_STACKS } from "./text";
import { BACKGROUND, type DrawOp, type ImageOp } from "./types";

export interface SvgExportOptions extends ExportOptions {
	/**
	 * Inline the hand font as base64 `@font-face` rules so the file looks right anywhere. The font
	 * must already be loaded (`await loadHandFont()`); only used when the export contains hand text.
	 */
	embedFonts?: boolean;
}

const num = (n: number) => String(Math.round(n * 100) / 100);

const ESCAPED: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

/** Most strings (and every base64 data URL) need no escaping, so one scan decides before anything is rebuilt. */
function esc(s: string): string {
	return /[&<>"]/.test(s) ? s.replace(/[&<>"]/g, (c) => ESCAPED[c]!) : s;
}

export function bytesToBase64(bytes: Uint8Array): string {
	// `Uint8Array.prototype.toBase64` is not in every engine yet; the chunked path below is the fallback.
	if ("toBase64" in bytes && typeof bytes.toBase64 === "function") return bytes.toBase64() as string;
	let bin = "";
	for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(bin);
}

function utf8ToBase64(s: string): string {
	return bytesToBase64(new TextEncoder().encode(s));
}

/** Opening tag of an export covering `box`, one unit per scene unit. */
function svgOpenTag({ x, y, w, h }: Box): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}" height="${num(h)}" viewBox="${num(x)} ${num(y)} ${num(w)} ${num(h)}">`;
}

/** A standalone SVG that shows `href` (a raster data URL) over `box`; the picture already holds the background. */
export function svgOfRaster(box: Box, href: string): string {
	return `${svgOpenTag(box)}<image href="${href}" x="${num(box.x)}" y="${num(box.y)}" width="${num(box.w)}" height="${num(box.h)}" preserveAspectRatio="none"/></svg>`;
}

function assetHref(asset: Asset, ink: string | undefined): string | null {
	if (asset.data === undefined) return null;
	return asset.mime === "image/svg+xml"
		? `data:image/svg+xml;base64,${utf8ToBase64(ink === undefined ? asset.data : tintSvg(asset.data, ink))}`
		: asset.data;
}

function opToSvg(op: DrawOp, layout: ExportLayout, imageToSvg: (op: ImageOp) => string): string {
	const { color, backgroundColor: bg } = layout;
	if (op.kind === "path") {
		const fill = op.fill ? (op.fill === BACKGROUND ? bg : color ? color(op.fill) : op.fill) : "none";
		let s = `<path d="${op.d}" fill="${esc(fill)}"`;
		if (op.stroke && op.width) {
			s += ` stroke="${esc(color ? color(op.stroke) : op.stroke)}" stroke-width="${num(op.width)}" stroke-linecap="${op.cap ?? "round"}" stroke-linejoin="round"`;
			if (op.dash) s += ` stroke-dasharray="${op.dash.map(num).join(" ")}"`;
		}
		return `${s}/>`;
	}
	if (op.kind === "text") {
		const anchor = op.align === "left" ? "start" : op.align === "right" ? "end" : "middle";
		const x = op.align === "left" ? op.x : op.align === "right" ? op.x + op.w : op.x + op.w / 2;
		const family = FONT_STACKS[op.family].replace(/"/g, "'");
		const attrs = `font-family="${esc(family)}" font-size="${num(op.size)}"${op.weight === 700 ? ' font-weight="bold"' : ""} fill="${esc(color ? color(op.color) : op.color)}" text-anchor="${anchor}" xml:space="preserve"`;
		return op.lines
			.map((line, i) =>
				line === ""
					? ""
					: `<text x="${num(x)}" y="${num(baselineY(op.y + i * op.lineHeight, op.size))}" ${attrs}>${esc(line)}</text>`,
			)
			.join("");
	}
	return imageToSvg(op);
}

/**
 * Render the scene (or the chosen elements) to a standalone SVG string. It uses the same
 * drawables as the canvas, so sketchy shapes are identical: nothing in here is random.
 */
export function exportSvg(scene: Scene, opts: SvgExportOptions = {}): string {
	return svgFromLayout(scene, layoutExport(scene, opts), opts);
}

/** `exportSvg` of a layout already computed for `scene` with the same options. */
export function svgFromLayout(scene: Scene, layout: ExportLayout, opts: SvgExportOptions): string {
	const { box, backgroundColor } = layout;
	const clips = new Map<string, number>();
	const defs: string[] = [];
	if (opts.embedFonts && layout.elements.some(elementUsesHandFont)) defs.push(`<style>${embeddedFontCss()}</style>`);

	// Repeated icons and images share one embedded payload, without changing how
	// each instance sizes the image or how single-use assets are represented.
	const repeated = new Map<string, boolean>();
	for (const el of layout.elements) {
		if (el.type === "image") repeated.set(el.assetId, repeated.has(el.assetId));
	}
	const images = new Map<string, string>();
	const imageToSvg = (op: ImageOp): string => {
		let ref = images.get(op.assetId);
		if (!ref) {
			const asset = scene.assets[op.assetId];
			const href = asset ? assetHref(asset, layout.ink) : null;
			// A server asset not yet inlined draws as the same placeholder as on canvas.
			if (!href)
				return `<rect x="${num(op.x)}" y="${num(op.y)}" width="${num(op.w)}" height="${num(op.h)}" fill="none" stroke="#9ca3af" stroke-dasharray="4 3"/>`;
			if (!repeated.get(op.assetId))
				return `<image href="${esc(href)}" x="${num(op.x)}" y="${num(op.y)}" width="${num(op.w)}" height="${num(op.h)}" preserveAspectRatio="none"/>`;
			ref = `mdimg${images.size}`;
			images.set(op.assetId, ref);
			defs.push(`<image id="${ref}" href="${esc(href)}" width="1" height="1" preserveAspectRatio="none"/>`);
		}
		return `<use href="#${ref}" transform="translate(${num(op.x)} ${num(op.y)}) scale(${num(op.w)} ${num(op.h)})"/>`;
	};

	const byId = new Map<string, Element>(scene.elements.map((e) => [e.id, e]));
	const clipFor = (frame: FrameElement): number => {
		let i = clips.get(frame.id);
		if (i === undefined) {
			i = clips.size;
			clips.set(frame.id, i);
			defs.push(
				`<clipPath id="mdclip${i}"><rect width="${num(frame.w)}" height="${num(frame.h)}" transform="matrix(${localTransform(frame).join(" ")})"/></clipPath>`,
			);
		}
		return i;
	};

	const body: string[] = [];
	for (const el of layout.elements) {
		const drawable = layout.drawables.get(el.id)!;
		const [a, b, c, d, e, f] = localTransform(el);
		const attrs: string[] = [];
		const identity = a === 1 && b === 0 && c === 0 && d === 1;
		attrs.push(
			identity ? `transform="translate(${num(e)} ${num(f)})"` : `transform="matrix(${a} ${b} ${c} ${d} ${e} ${f})"`,
		);
		if (el.style.opacity < 1) attrs.push(`opacity="${num(el.style.opacity)}"`);
		const inner = drawable.ops.map((op) => opToSvg(op, layout, imageToSvg)).join("");
		let g = `<g ${attrs.join(" ")}>${inner}</g>`;
		const frame = el.frameId ? byId.get(el.frameId) : undefined;
		if (frame?.type === "frame") g = `<g clip-path="url(#mdclip${clipFor(frame)})">${g}</g>`;
		body.push(g);
	}

	const { x, y, w, h } = box;
	const head = svgOpenTag(box);
	const bg = layout.paintBackground
		? `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="${esc(backgroundColor)}"/>`
		: "";
	return `${head}${defs.length ? `<defs>${defs.join("")}</defs>` : ""}${bg}${body.join("")}</svg>`;
}
