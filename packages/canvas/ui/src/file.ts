import type { XmlElement } from "@opal/canvas-assets";
import { parseSanitizedSvg, serializeSvg } from "@opal/canvas-assets/svg";
import { createScene, type Asset, type Element, type Scene } from "@opal/canvas-model";

const FILE_KIND = "opal-canvas";
const SCENE_KIND = createScene().kind;
const CLIPBOARD_KIND = `${SCENE_KIND}/clipboard`;
const MAX_FILE = 32 * 1024 * 1024;
const MAX_SIDE = 100_000;
const MAX_RASTER = 4096;

function requireValid(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`Invalid Opal Canvas: ${message}`);
}

// Bound the work of JSON.parse itself. Also reject duplicate properties before
// the parser can silently replace their values, including escaped duplicates.
function checkSource(source: string, checkKeys: boolean) {
	requireValid(typeof source === "string" && source.length <= MAX_FILE, "file too large");
	const levels: { keys: Set<string>; object: boolean; atKey: boolean }[] = [];
	let depth = 0;
	let separators = 0;
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		const level = levels[depth - 1];
		if (c === '"') {
			const start = i++;
			let escaped = false;
			for (; i < source.length && source[i] !== '"'; i++) {
				if (source[i] === "\\") {
					escaped = true;
					i++;
				}
			}
			if (i >= source.length) return false;
			if (checkKeys && level?.atKey) {
				const key: string = escaped ? JSON.parse(source.slice(start, i + 1)) : source.slice(start + 1, i);
				requireValid(safeKey(key) && !level.keys.has(key), "unsafe or duplicate property");
				level.keys.add(key);
				level.atKey = false;
			}
		} else if (c === "{" || c === "[") {
			requireValid(depth < 32, "too deeply nested");
			const next = (levels[depth] ??= { keys: new Set(), object: false, atKey: false });
			next.object = c === "{";
			next.atKey = next.object;
			depth++;
		} else if (c === "}" || c === "]") {
			if (!level || level.object !== (c === "}")) return false;
			level.keys.clear();
			depth--;
		} else if (c === ",") {
			requireValid(++separators <= 1_000_000, "too many entries");
			if (level?.object) level.atKey = true;
		}
	}
	return depth === 0;
}

export function emptyCanvas(): string {
	return serializeCanvas(createScene());
}

export function parseCanvas(source: string): Scene {
	let file: unknown;
	try {
		requireValid(checkSource(source, true), "expected JSON");
		file = JSON.parse(source);
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		throw new Error("Invalid Opal Canvas: expected JSON");
	}
	requireValid(record(file) && file.kind === FILE_KIND, "wrong file kind");
	requireValid(file.version === 1, "unsupported file version");
	file.kind = SCENE_KIND;
	const scene = file as unknown as Scene;
	validateScene(scene);
	return scene;
}

export function serializeCanvas(scene: Scene): string {
	validateScene(scene);
	let characters = 0;
	let entries = 0;
	const source = JSON.stringify({ ...scene, kind: FILE_KIND }, (_key: string, value: unknown) => {
		characters += typeof value === "string" ? value.length : 0;
		requireValid(++entries <= 1_000_000 && characters <= MAX_FILE, "scene too large");
		return value;
	});
	checkSource(source, false);
	return source;
}

// Vault paths are raw filenames, not URLs. Reject also separators/traversal
// disguised behind percent escapes; the two hosts must resolve the same note.
export function isNotePath(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length <= 4096 &&
		/\.md$/i.test(value) &&
		!/[\\:?#]|[^\x20-\x7e\u0080-\uffff]|%(?:[01][\da-f]|23|25|2e|2f|3a|3f|5c|7f)/i.test(value) &&
		value.split("/").every((part) => !!part && part.trim() === part && part !== "." && part !== "..")
	);
}

type Check = (value: unknown) => boolean;

function record(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

// Reject unknown fields rather than quietly stripping unsupported content. The
// open extension point is element.data, validated separately as bounded JSON.
function fields(schema: Record<string, Check>): Check {
	return (value) => {
		if (!record(value)) return false;
		for (const key in value) if (!Object.hasOwn(schema, key)) return false;
		for (const key in schema) if (!schema[key]!(value[key])) return false;
		return true;
	};
}

const optional =
	(check: Check): Check =>
	(v) =>
		v === undefined || check(v);
const oneOf =
	(...values: unknown[]): Check =>
	(v) =>
		values.includes(v);
const range =
	(min: number, max: number): Check =>
	(v) =>
		typeof v === "number" && v >= min && v <= max;
const text =
	(max: number): Check =>
	(v) =>
		typeof v === "string" && v.length <= max;
const boolean: Check = (v) => typeof v === "boolean";
const color: Check = (v) =>
	typeof v === "string" && /^(?:transparent|#[\da-f]{3,4}|#[\da-f]{6}(?:[\da-f]{2})?)$/i.test(v);
const safeKey = (key: string) => key !== "prototype" && key !== "toJSON" && !Object.hasOwn(Object.prototype, key);
const id: Check = (v) => typeof v === "string" && /^[\w.:-]{1,256}$/.test(v) && safeKey(v);
const coordinate = range(-1_000_000, 1_000_000);
const fraction = range(0, 1);
const grid = range(1, 10_000);
const settings = fields({ background: color, grid: (v) => v === null || grid(v), gridSize: optional(grid) });
const style = fields({
	stroke: color,
	fill: color,
	textColor: color,
	fillStyle: oneOf("none", "solid", "hachure", "cross-hatch", "zigzag"),
	strokeWidth: range(0, 512),
	strokeStyle: oneOf("solid", "dashed", "dotted"),
	roughness: oneOf(0, 1, 2),
	radius: range(0, MAX_SIDE),
	opacity: fraction,
	fontFamily: oneOf("hand", "sans", "mono"),
	fontSize: range(1, 2048),
	textAlign: oneOf("left", "center", "right"),
	verticalAlign: oneOf("top", "middle", "bottom"),
});

function list(check: Check, max: number, min = 0): Check {
	return (v) => {
		if (!Array.isArray(v) || v.length < min || v.length > max) return false;
		for (const item of v) if (!check(item)) return false;
		return true;
	};
}

const sourceCode = optional(text(256_000));

function metadata(value: unknown): boolean {
	let remaining = 20_000;
	function json(item: unknown, depth: number): boolean {
		if (--remaining < 0 || depth > 20) return false;
		if (Array.isArray(item)) {
			for (const child of item) if (!json(child, depth + 1)) return false;
			return true;
		}
		if (record(item)) {
			for (const key in item) if (!safeKey(key) || !json(item[key], depth + 1)) return false;
			return true;
		}
		return item === null || typeof item === "boolean" || Number.isFinite(item) || typeof item === "string";
	}
	return (
		record(value) &&
		json(value, 0) &&
		sourceCode(value.opalMermaid) &&
		sourceCode(value.opalArchitecture) &&
		(value.opalNote === undefined || isNotePath(value.opalNote)) &&
		(value.opalLink === undefined || isNotePath(value.opalLink)) &&
		!(value.opalMermaid !== undefined && value.opalNote !== undefined)
	);
}

const base = {
	id,
	x: coordinate,
	y: coordinate,
	w: range(0, MAX_SIDE),
	h: range(0, MAX_SIDE),
	angle: coordinate,
	style,
	locked: boolean,
	version: (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0,
	groupIds: list(id, 64),
	frameId: optional(id),
	data: optional(metadata),
};
const label = optional(fields({ text: text(64_000), position: optional(oneOf("center", "above", "below")) }));
const point = list(coordinate, 2, 2);
const binding = optional(fields({ elementId: id, gap: range(0, 10_000), anchor: optional(list(fraction, 2, 2)) }));
const head = oneOf(
	"none",
	"arrow",
	"triangle",
	"triangle-outline",
	"dot",
	"circle-outline",
	"bar",
	"diamond",
	"diamond-outline",
	"one",
	"many",
	"one-only",
	"zero-or-one",
	"one-or-many",
	"zero-or-many",
);
const column = fields({
	name: text(4096),
	dataType: optional(text(4096)),
	key: optional(oneOf("pk", "fk", "pk-fk")),
	nullable: optional(boolean),
	note: optional(text(64_000)),
});
const elements = {
	shape: fields({
		...base,
		type: oneOf("shape"),
		label,
		shape: oneOf(
			"rectangle",
			"ellipse",
			"diamond",
			"triangle",
			"parallelogram",
			"hexagon",
			"cylinder",
			"document",
			"cloud",
			"note",
		),
	}),
	text: fields({ ...base, type: oneOf("text"), text: text(64_000), autoSize: boolean }),
	frame: fields({ ...base, type: oneOf("frame"), name: text(4096) }),
	table: fields({
		...base,
		type: oneOf("table"),
		name: text(4096),
		schema: optional(text(4096)),
		columns: list(column, 2048),
	}),
	image: fields({ ...base, type: oneOf("image"), label, assetId: id }),
	freedraw: fields({
		...base,
		type: oneOf("freedraw"),
		points: list(point, 50_000, 1),
		pressures: list(fraction, 50_000),
	}),
	connector: fields({
		...base,
		type: oneOf("connector"),
		points: list(point, 4096, 2),
		label,
		routing: oneOf("straight", "elbow", "curved"),
		start: binding,
		end: binding,
		startHead: head,
		endHead: head,
	}),
} satisfies Record<Element["type"], Check>;

const sourceText: Check = (v) => typeof v === "string" && v.length > 0 && v.length <= 1024;
const asset = fields({
	id,
	mime: oneOf("image/svg+xml", "image/png", "image/jpeg", "image/gif", "image/webp"),
	data: text(MAX_FILE),
	width: range(Number.MIN_VALUE, MAX_SIDE),
	height: range(Number.MIN_VALUE, MAX_SIDE),
	source: optional(fields({ iconKey: sourceText, packId: sourceText, license: sourceText })),
	hash: optional((v) => typeof v === "string" && /^[a-f\d]{64}$/i.test(v)),
});

// XML 1.0 Char production, negated. Keep astral text and reject lone surrogates.
export const invalidXmlChars = /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;

function validateSvg(svg: string) {
	requireValid(svg.length <= 2_000_000, "SVG too large");
	requireValid(svg.search(invalidXmlChars) < 0, "invalid SVG characters");
	// Require the exact output of the shared importer. Sanitizing on open would
	// silently alter a file, and accepting nested image URLs would bypass it.
	const root = parseSanitizedSvg(svg);
	requireValid(serializeSvg(root) === svg, "unsafe or noncanonical SVG");
	const ids = new Map<string, XmlElement>();
	function inspect(node: XmlElement) {
		requireValid(node.name !== "image" && node.name !== "feImage", "nested SVG image");
		const name = node.attrs.get("id");
		if (name) {
			requireValid(!ids.has(name), "duplicate SVG ID");
			ids.set(name, node);
		}
		for (const [key, value] of node.attrs) {
			if (key === "xmlns" || key === "xmlns:xlink") continue;
			requireValid(
				!/^(?:src|xml:base)$/i.test(key) && !/(?:javascript:|data:|:\/\/|image-set\s*\()/i.test(value),
				"unsafe SVG URL",
			);
			if (key.toLowerCase() === "href") requireValid(value.startsWith("#"), "external SVG link");
		}
		for (const child of node.children) if (child.type === "element") inspect(child);
	}
	inspect(root);
	// An acyclic chain of <use> tags can still expand exponentially.
	const counts = new Map<XmlElement, number>();
	function expansionSize(node: XmlElement, depth: number): number {
		requireValid(depth <= 128, "SVG too complex");
		const cached = counts.get(node);
		if (cached !== undefined) {
			requireValid(cached > 0, "SVG too complex: cyclic use");
			return cached;
		}
		counts.set(node, 0); // Mark this branch as in progress.
		let count = 1;
		if (node.name === "use") {
			const target = ids.get((node.attrs.get("href") ?? node.attrs.get("xlink:href") ?? "").slice(1));
			requireValid(target, "missing SVG target");
			count += expansionSize(target, depth + 1);
		}
		for (const child of node.children) {
			if (child.type === "element") count += expansionSize(child, depth + 1);
			requireValid(count <= 50_000, "SVG too complex");
		}
		requireValid(count <= 50_000, "SVG too complex");
		counts.set(node, count);
		return count;
	}
	expansionSize(root, 0);
}

// Read dimensions from the actual bytes, not just the untrusted metadata. The
// browser still performs the full image decode when the image is displayed.
function validateRaster({ mime, width, height }: Asset, data: string) {
	const prefix = `data:${mime};base64,`;
	requireValid(data.startsWith(prefix), "wrong image MIME type");
	const encoded = data.slice(prefix.length);
	requireValid(encoded.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded), "invalid base64 image");
	const bytes = atob(encoded);
	const byte = (i: number) => bytes.charCodeAt(i);
	const be16 = (i: number) => byte(i) * 256 + byte(i + 1);
	const be32 = (i: number) => be16(i) * 65536 + be16(i + 2);
	const le16 = (i: number) => byte(i) + byte(i + 1) * 256;
	const le24 = (i: number) => le16(i) + byte(i + 2) * 65536;
	let w = 0;
	let h = 0;
	if (mime === "image/png" && bytes.startsWith("\x89PNG\r\n\x1a\n") && be32(8) === 13 && bytes.startsWith("IHDR", 12)) {
		let hasImage = false;
		for (let i = 33; i <= bytes.length - 12;) {
			const length = be32(i);
			const next = i + length + 12;
			requireValid(next <= bytes.length, "truncated PNG chunk");
			if (bytes.startsWith("IDAT", i + 4) && length > 0) hasImage = true;
			if (bytes.startsWith("IEND", i + 4)) {
				requireValid(hasImage && length === 0 && next === bytes.length, "invalid PNG image");
				w = be32(16);
				h = be32(20);
				break;
			}
			i = next;
		}
	} else if (mime === "image/gif" && /^GIF8[79]a/.test(bytes) && bytes.endsWith(";")) {
		w = le16(6);
		h = le16(8);
		let frames = 0;
		// Skip color tables and sub-blocks rather than interpreting compressed pixels.
		let i = 13 + (byte(10) & 128 ? 3 * (2 << (byte(10) & 7)) : 0);
		while (i < bytes.length - 1) {
			switch (byte(i++)) {
				case 0x21:
					i++;
					break; // Extension label, then sub-blocks.
				case 0x2c: {
					const frameWidth = le16(i + 4);
					const frameHeight = le16(i + 6);
					requireValid(
						frameWidth > 0 && frameHeight > 0 && le16(i) + frameWidth <= w && le16(i + 2) + frameHeight <= h,
						"invalid GIF frame",
					);
					frames++;
					i += 10 + (byte(i + 8) & 128 ? 3 * (2 << (byte(i + 8) & 7)) : 0);
					break;
				}
				default:
					throw new Error("Invalid Opal Canvas: invalid GIF block");
			}
			for (let size = byte(i++); size > 0; size = byte(i++)) i += size;
			requireValid(i <= bytes.length - 1, "truncated GIF block");
		}
		requireValid(frames > 0 && i === bytes.length - 1, "invalid GIF image");
	} else if (mime === "image/webp" && bytes.startsWith("RIFF") && bytes.startsWith("WEBP", 8)) {
		const le32 = (i: number) => le24(i) + byte(i + 3) * 16777216;
		requireValid(le32(4) === bytes.length - 8, "invalid WebP length");
		let hasImage = false;
		for (let i = 12; i < bytes.length;) {
			requireValid(i + 8 <= bytes.length, "truncated WebP chunk");
			const length = le32(i + 4);
			const next = i + 8 + length + (length % 2);
			requireValid(next <= bytes.length, "truncated WebP chunk");
			if (bytes.startsWith("VP8X", i) && i === 12 && length === 10) {
				w = le24(i + 12) + 1;
				h = le24(i + 15) + 1;
			} else if (bytes.startsWith("VP8 ", i) && length > 10 && bytes.startsWith("\x9d\x01\x2a", i + 11)) {
				const frameWidth = le16(i + 14) & 0x3fff;
				const frameHeight = le16(i + 16) & 0x3fff;
				w ||= frameWidth;
				h ||= frameHeight;
				hasImage ||= w === frameWidth && h === frameHeight;
			} else if (bytes.startsWith("VP8L", i) && length > 5 && byte(i + 8) === 0x2f) {
				const frameWidth = (le16(i + 9) & 0x3fff) + 1;
				const frameHeight = ((le24(i + 10) >> 6) & 0x3fff) + 1;
				w ||= frameWidth;
				h ||= frameHeight;
				hasImage ||= w === frameWidth && h === frameHeight;
			} else if (bytes.startsWith("ANMF", i) && length > 24) {
				requireValid(
					le24(i + 8) * 2 + le24(i + 14) + 1 <= w && le24(i + 11) * 2 + le24(i + 17) + 1 <= h,
					"invalid WebP frame",
				);
				hasImage = true;
			}
			i = next;
		}
		requireValid(hasImage, "missing WebP image");
	} else if (mime === "image/jpeg" && bytes.startsWith("\xff\xd8") && bytes.includes("\xff\xd9", 2)) {
		for (let i = 2; i < bytes.length && byte(i) === 255;) {
			while (byte(i) === 255) i++;
			const marker = byte(i++);
			const length = be16(i);
			if (length < 2 || i + length > bytes.length || marker === 0xda) break;
			if (marker >= 0xc0 && marker <= 0xc3 && length >= 8) {
				w = be16(i + 5);
				h = be16(i + 3);
				break;
			}
			i += length;
		}
	}
	requireValid(
		w > 0 &&
			h > 0 &&
			w <= MAX_RASTER &&
			h <= MAX_RASTER &&
			((w === width && h === height) || (mime === "image/jpeg" && w === height && h === width)),
		"invalid image dimensions or format",
	);
}

// The editor reuses assets between immutable scene revisions. Avoid parsing
// multi-megabyte image payloads again on every edit, even while typing.
const checked = new WeakMap<Asset, Pick<Asset, "mime" | "data" | "width" | "height">>();

export function validateInlineAsset(entry: Asset): asserts entry is Asset & { data: string } {
	requireValid(asset(entry), "invalid inline asset");
	const { mime, data, width, height } = entry;
	requireValid(data, "missing image data");
	const cached = checked.get(entry);
	if (cached && cached.mime === mime && cached.data === data && cached.width === width && cached.height === height)
		return;
	if (mime === "image/svg+xml") validateSvg(data);
	else validateRaster(entry, data);
	checked.set(entry, { mime, data, width, height });
}

function validateAssets(assets: Scene["assets"]) {
	let count = 0;
	let pixels = 0;
	let characters = 0;
	for (const key in assets) {
		const entry = assets[key]!;
		requireValid(++count <= 2048, "too many assets");
		validateInlineAsset(entry);
		requireValid(entry.id === key, "invalid inline asset ID");
		characters += entry.data.length;
		requireValid(characters <= MAX_FILE, "too much image data");
		if (entry.mime === "image/svg+xml") {
			// Match ImageStore's SVG raster size: small vectors are drawn at up to 4x, with a 1024 px long-side cap.
			const scale = Math.min(4, 1024 / Math.max(entry.width, entry.height));
			pixels +=
				Math.max(1, Math.round(entry.width * scale)) * Math.max(1, Math.round(entry.height * scale));
		} else {
			pixels += entry.width * entry.height;
		}
		requireValid(pixels <= 64 * 1024 * 1024, "too many image pixels");
	}
}

const contents = { assets: record, elements: (v: unknown) => Array.isArray(v) && v.length <= 10_000 };
const sceneFields = fields({ kind: oneOf(SCENE_KIND), version: oneOf(1), settings, ...contents });
const clipboardFields = fields({ type: oneOf(CLIPBOARD_KIND), version: oneOf(1), ...contents });

/** Validate native drawing data before the editor's clipboard parser sees it. */
export function validateClipboard(source: string): boolean {
	if (!source.startsWith("{") || !checkSource(source, false)) return false;
	let data: unknown;
	try {
		data = JSON.parse(source);
	} catch {
		return false; // Conventional text, including incomplete JSON.
	}
	if (!record(data) || data.type !== CLIPBOARD_KIND) return false;
	checkSource(source, true);
	requireValid(clipboardFields(data), "unsupported clipboard drawing");
	validateContents(data as unknown as Pick<Scene, "assets" | "elements">, true);
	return true;
}

export function validateScene(scene: Scene): void {
	requireValid(sceneFields(scene), "unsupported scene or settings");
	validateContents(scene, false);
}

function validateContents(scene: Pick<Scene, "assets" | "elements">, partial: boolean) {
	validateAssets(scene.assets);
	const byId = new Map<string, Element>();
	let hatching = 0;
	for (const el of scene.elements) {
		requireValid(
			record(el) && typeof el.type === "string" && Object.hasOwn(elements, el.type) && elements[el.type](el),
			"invalid element",
		);
		requireValid(!byId.has(el.id), "duplicate element ID");
		byId.set(el.id, el);
		if (el.groupIds.length) requireValid(new Set(el.groupIds).size === el.groupIds.length, "duplicate group ID");
		if (el.type === "connector" || el.type === "freedraw") {
			requireValid(el.points[0]![0] === 0 && el.points[0]![1] === 0, "invalid first point");
			if (el.type === "freedraw")
				requireValid(!el.pressures.length || el.pressures.length === el.points.length, "invalid pressures");
		} else {
			requireValid(el.w > 0 && el.h > 0, "invalid box");
		}
		if (el.style.fillStyle !== "none" && el.style.fillStyle !== "solid") {
			hatching += el.w + el.h;
			requireValid(hatching <= 2_000_000, "too much patterned fill");
		}
		if (el.type === "image") requireValid(Object.hasOwn(scene.assets, el.assetId), "missing image asset");
	}
	for (const el of scene.elements) {
		if (el.frameId !== undefined) {
			const frame = byId.get(el.frameId);
			requireValid(el.type !== "frame" && (frame?.type === "frame" || (partial && !frame)), "invalid frame reference");
		}
		if (el.type !== "connector") continue;
		for (const endpoint of [el.start, el.end]) {
			if (!endpoint) continue;
			const target = byId.get(endpoint.elementId);
			requireValid(
				target
					? target.type === "shape" || target.type === "image" || target.type === "table" || target.type === "text"
					: partial,
				"invalid connector target",
			);
		}
	}
}
