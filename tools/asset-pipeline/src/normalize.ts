import {
	convertToCurrentColor,
	detectMono,
	idPrefixFor,
	intrinsicSize,
	parseSanitizedSvg,
	prefixIds,
	serializeSvg,
	type XmlElement,
} from "@opal/canvas-assets";
import { type Config, optimize } from "svgo";
import type { MonoPolicy } from "./types";

/**
 * SVGO runs the default preset (comments, metadata, editor namespaces, empty groups, path/number
 * minification, style inlining, id minification...) plus removeDimensions. In SVGO 4 removeViewBox is no longer
 * part of the preset, so the viewBox (our only size information) survives while width/height are stripped.
 * floatPrecision 2: icons render at 16-128 px, two decimals of a 24-512 unit grid is sub-pixel.
 */
const SVGO_CONFIG: Config = {
	multipass: true,
	plugins: [{ name: "preset-default", params: { floatPrecision: 2 } }, "removeDimensions", "removeScripts"],
};

const DRAWN_ELEMENTS: Record<string, true> = {
	path: true,
	rect: true,
	circle: true,
	ellipse: true,
	polygon: true,
	polyline: true,
	line: true,
	text: true,
	use: true,
};

/** Every drawn element sets its own fill, and no stylesheet could set one, so a fill on the root is never inherited by anything. */
function everyShapeHasOwnFill(element: XmlElement): boolean {
	if (element.name === "style") return false;
	if (
		DRAWN_ELEMENTS[element.name] === true &&
		!element.attrs.has("fill") &&
		!/fill\s*:/.test(element.attrs.get("style") ?? "")
	)
		return false;
	return element.children.every((child) => child.type !== "element" || everyShapeHasOwnFill(child));
}

export interface NormalizedIcon {
	svg: string;
	w: number;
	h: number;
	mono: boolean;
}

/**
 * Raw source SVG -> sanitized, optimized, id-prefixed SVG plus metadata.
 * Order matters: sanitize before SVGO (never feed it hostile markup), sanitize again after (SVGO may
 * reintroduce nothing dangerous, but the shipped bytes must be provably the sanitizer's output), then
 * recolor, and prefix last so SVGO's short ids are the ones being prefixed.
 */
export function normalizeIcon(rawSvg: string, key: string, monoPolicy: MonoPolicy): NormalizedIcon {
	const optimized = optimize(serializeSvg(parseSanitizedSvg(rawSvg)), SVGO_CONFIG).data;
	const root = parseSanitizedSvg(optimized);

	const size = intrinsicSize(root);
	if (!size) throw new Error(`${key}: SVG has neither a viewBox nor numeric width/height`);
	if (!root.attrs.has("viewBox")) root.attrs.set("viewBox", `0 0 ${size.w} ${size.h}`);
	root.attrs.delete("width");
	root.attrs.delete("height");

	const mono = monoPolicy === "always" || (monoPolicy === "auto" && detectMono(root));
	// Some official marks (Microsoft's Fabric set) carry a leftover `fill="currentColor"` on the root although every shape paints itself; brand artwork must not mention currentColor, or a theme could tint it.
	if (!mono && root.attrs.get("fill") === "currentColor" && everyShapeHasOwnFill(root)) root.attrs.delete("fill");
	if (mono) convertToCurrentColor(root);

	prefixIds(root, idPrefixFor(key));
	return { svg: serializeSvg(root), w: size.w, h: size.h, mono };
}
