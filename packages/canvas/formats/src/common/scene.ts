/**
 * Validation and normalisation of Mewdraw elements stashed inside other formats (the original element kept in
 * Excalidraw `customData` or a draw.io attribute) and parsed from untrusted JSON.
 * Missing optional fields get model defaults; structurally broken elements are rejected rather than repaired.
 */
import {
	type ArrowHead,
	type Binding,
	type Element,
	type Label,
	type Routing,
	type ShapeKind,
	type Style,
	type TableColumn,
	type Vec2,
	DEFAULT_STYLE,
} from "@opal/canvas-model";

export const SHAPE_KINDS: readonly ShapeKind[] = [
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
];

export const ARROW_HEADS: readonly ArrowHead[] = [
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
];

type Obj = Record<string, unknown>;

export function isObject(value: unknown): value is Obj {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function vec(value: unknown): Vec2 | undefined {
	if (!Array.isArray(value) || value.length < 2) return undefined;
	const x = num(value[0]);
	const y = num(value[1]);
	return x === undefined || y === undefined ? undefined : [x, y];
}

function points(value: unknown): Vec2[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out: Vec2[] = [];
	for (const p of value) {
		const v = vec(p);
		if (!v) return undefined;
		out.push(v);
	}
	return out;
}

/** Style stored as a delta from `DEFAULT_STYLE` (or a full style) back to a complete style. */
export function normalizeStyle(raw: unknown): Style {
	const style: Style = { ...DEFAULT_STYLE };
	if (!isObject(raw)) return style;
	for (const key of Object.keys(DEFAULT_STYLE) as (keyof Style)[]) {
		const value = raw[key];
		if (value !== undefined && typeof value === typeof DEFAULT_STYLE[key]) (style as unknown as Obj)[key] = value;
	}
	return style;
}

/** Style reduced to the fields that differ from `DEFAULT_STYLE`, for compact embedding. */
export function styleDelta(style: Style): Partial<Style> {
	const delta: Partial<Style> = {};
	for (const key of Object.keys(DEFAULT_STYLE) as (keyof Style)[]) {
		if (style[key] !== DEFAULT_STYLE[key]) (delta as Obj)[key] = style[key];
	}
	return delta;
}

function normalizeLabel(raw: unknown): Label | undefined {
	if (!isObject(raw) || typeof raw.text !== "string") return undefined;
	const position =
		raw.position === "below" || raw.position === "above" || raw.position === "center" ? raw.position : undefined;
	return position ? { text: raw.text, position } : { text: raw.text };
}

function normalizeBinding(raw: unknown): Binding | undefined {
	if (!isObject(raw) || typeof raw.elementId !== "string" || raw.elementId === "") return undefined;
	const anchor = vec(raw.anchor);
	const binding: Binding = { elementId: raw.elementId, gap: num(raw.gap) ?? 0 };
	if (anchor) binding.anchor = anchor;
	return binding;
}

function normalizeColumn(raw: unknown): TableColumn | undefined {
	if (!isObject(raw) || typeof raw.name !== "string") return undefined;
	const col: TableColumn = { name: raw.name };
	if (typeof raw.dataType === "string") col.dataType = raw.dataType;
	if (raw.key === "pk" || raw.key === "fk" || raw.key === "pk-fk") col.key = raw.key;
	if (typeof raw.nullable === "boolean") col.nullable = raw.nullable;
	if (typeof raw.note === "string") col.note = raw.note;
	return col;
}

/** Returns a complete, well-typed element or null when `raw` is not a recognisable Mewdraw element. */
export function normalizeElement(raw: unknown): Element | null {
	if (!isObject(raw) || typeof raw.id !== "string" || raw.id === "" || typeof raw.type !== "string") return null;
	const x = num(raw.x);
	const y = num(raw.y);
	const w = num(raw.w);
	const h = num(raw.h);
	if (x === undefined || y === undefined || w === undefined || h === undefined) return null;
	const base = {
		id: raw.id,
		x,
		y,
		w,
		h,
		angle: num(raw.angle) ?? 0,
		style: normalizeStyle(raw.style),
		groupIds: Array.isArray(raw.groupIds) ? raw.groupIds.filter((g): g is string => typeof g === "string") : [],
		locked: raw.locked === true,
		version: num(raw.version) ?? 1,
		...(typeof raw.frameId === "string" ? { frameId: raw.frameId } : {}),
		...(typeof raw.link === "string" ? { link: raw.link } : {}),
		...(isObject(raw.data) ? { data: raw.data } : {}),
	};
	const label = normalizeLabel(raw.label);
	switch (raw.type) {
		case "shape": {
			const shape = SHAPE_KINDS.includes(raw.shape as ShapeKind) ? (raw.shape as ShapeKind) : "rectangle";
			return { ...base, type: "shape", shape, ...(label ? { label } : {}) };
		}
		case "text":
			return {
				...base,
				type: "text",
				text: typeof raw.text === "string" ? raw.text : "",
				autoSize: raw.autoSize !== false,
			};
		case "connector": {
			const pts = points(raw.points);
			if (!pts || pts.length < 2) return null;
			const routing: Routing = raw.routing === "elbow" || raw.routing === "curved" ? raw.routing : "straight";
			const start = normalizeBinding(raw.start);
			const end = normalizeBinding(raw.end);
			return {
				...base,
				type: "connector",
				points: pts,
				routing,
				startHead: ARROW_HEADS.includes(raw.startHead as ArrowHead) ? (raw.startHead as ArrowHead) : "none",
				endHead: ARROW_HEADS.includes(raw.endHead as ArrowHead) ? (raw.endHead as ArrowHead) : "arrow",
				...(start ? { start } : {}),
				...(end ? { end } : {}),
				...(label ? { label } : {}),
			};
		}
		case "freedraw": {
			const pts = points(raw.points);
			if (!pts) return null;
			const pressures = Array.isArray(raw.pressures)
				? raw.pressures.filter((p): p is number => typeof p === "number")
				: [];
			return { ...base, type: "freedraw", points: pts, pressures };
		}
		case "image":
			if (typeof raw.assetId !== "string") return null;
			return { ...base, type: "image", assetId: raw.assetId, ...(label ? { label } : {}) };
		case "frame":
			return { ...base, type: "frame", name: typeof raw.name === "string" ? raw.name : "" };
		case "table": {
			const columns = Array.isArray(raw.columns)
				? raw.columns.map(normalizeColumn).filter((c): c is TableColumn => !!c)
				: [];
			return {
				...base,
				type: "table",
				name: typeof raw.name === "string" ? raw.name : "",
				...(typeof raw.schema === "string" ? { schema: raw.schema } : {}),
				columns,
			};
		}
		default:
			return null;
	}
}

export const ASSET_MIMES: readonly string[] = ["image/svg+xml", "image/png", "image/jpeg", "image/webp", "image/gif"];

/** Compact JSON-safe copy of an element for stashing next to a foreign-format element (style as a delta). */
export function packElement(el: Element): Record<string, unknown> {
	return { ...el, style: styleDelta(el.style) };
}
