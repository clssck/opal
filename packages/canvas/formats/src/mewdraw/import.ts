/**
 * `.mewdraw` text to a scene. Reads only the source-of-truth sections (`elements`, `connectors`, `assets`,
 * `slides`, `meta`); `graph`, `layout` and `meaning` are ignored. Every problem is collected with its document
 * path and source line before anything is thrown, so a hand-written file can be fixed in one pass.
 */
import { BIND_GAP, fitText } from "@opal/canvas-editor";
import {
	PRESENTATION_LIMITS,
	createScene,
	newId,
	normalizeLinear,
	type ArrowHead,
	type Asset,
	type Binding,
	type ConnectorElement,
	type Element,
	type ElementBase,
	type Id,
	type Label,
	type Scene,
	type ShapeKind,
	type Slide,
	type Style,
	type TableColumn,
	type Vec2,
} from "@opal/canvas-model";
import { TABLE_MIN_W, tableHeight } from "@opal/canvas-render";
import { EXTRA_KEY } from "./export";
import { autoPlace } from "./place";
import {
	FILL_STYLES,
	FONTS,
	FORMAT_VERSION,
	ROUGHNESS,
	SIDES,
	SIDE_ANCHOR,
	STROKE_STYLES,
	STYLE_KEYS,
	TEXT_ALIGNS,
	VERTICAL_ALIGNS,
	typeStyle,
} from "./shared";
import { MewdrawFormatError, parseYaml, type Parsed, type Problem } from "./yaml";

export interface ParsedMewdraw {
	scene: Scene;
	/** `meta.title`, empty when absent. */
	title: string;
	/** Things that were accepted but deserve a look (unknown keys kept as passthrough, ignored sections). */
	warnings: Problem[];
}

type Dict = Record<string, unknown>;

const SHAPES: readonly ShapeKind[] = [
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
const ELEMENT_TYPES = ["shape", "text", "frame", "table", "image", "freedraw"] as const;
const HEADS: readonly ArrowHead[] = [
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
const ROUTINGS = ["straight", "elbow", "curved"] as const;
const LABEL_POSITIONS = ["center", "below", "above"] as const;
const KEYS = ["pk", "fk", "pk-fk"] as const;
const MIMES = ["image/svg+xml", "image/png", "image/jpeg", "image/webp", "image/gif"] as const;
const EFFECTS = ["fade", "appear"] as const;

const COMMON_KEYS = ["z", "frame", "groups", "locked", "link", "version", "intent", "style", "data"];
const ELEMENT_KNOWN = new Set([
	"id",
	"uid",
	"type",
	"shape",
	"label",
	"label_position",
	"text",
	"auto_size",
	"name",
	"schema",
	"columns",
	"asset",
	"icon",
	"at",
	"size",
	"angle",
	"points",
	"pressures",
	...COMMON_KEYS,
]);
const CONNECTOR_KNOWN = new Set([
	"id",
	"uid",
	"from",
	"to",
	"routing",
	"route",
	"start_head",
	"end_head",
	"label",
	"label_position",
	"angle",
	...COMMON_KEYS,
]);
/** Derived keys a file may carry (the writer emits them); they are read by nobody. */
const IGNORED_CONNECTOR_KEYS = new Set(["direction", "label_at", "dashed"]);
const TOP_KEYS = new Set([
	"mewdraw",
	"meta",
	"elements",
	"connectors",
	"assets",
	"slides",
	"graph",
	"layout",
	"meaning",
]);
const STYLE_FROM_FILE = new Map((Object.entries(STYLE_KEYS) as [keyof Style, string][]).map(([k, v]) => [v, k]));

const isDict = (v: unknown): v is Dict => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isList: (v: unknown) => v is unknown[] = Array.isArray;

const join = (path: string, key: string | number): string =>
	typeof key === "number" ? `${path}[${key}]` : path === "" ? key : `${path}.${key}`;
const describe = (v: unknown): string =>
	v === null
		? "null"
		: Array.isArray(v)
			? "a list"
			: typeof v === "object"
				? "a mapping"
				: `${typeof v} ${JSON.stringify(v)}`;

class Reader {
	readonly problems: Problem[] = [];
	readonly warnings: Problem[] = [];
	constructor(readonly parsed: Parsed) {}

	private at(path: string, message: string): Problem {
		const line = this.parsed.lineOf(path);
		return { path, message, ...(line === undefined ? {} : { line }) };
	}
	fail(path: string, message: string): void {
		this.problems.push(this.at(path, message));
	}
	warn(path: string, message: string): void {
		this.warnings.push(this.at(path, message));
	}

	/** `rec[key]` when present; reports a missing required key. */
	has(rec: Dict, path: string, key: string, required: boolean): boolean {
		if (rec[key] !== undefined && rec[key] !== null) return true;
		if (required) this.fail(join(path, key), "missing");
		return false;
	}
	str(rec: Dict, path: string, key: string, required = false): string | undefined {
		if (!this.has(rec, path, key, required)) return undefined;
		const v = rec[key];
		if (typeof v === "string") return v;
		this.fail(join(path, key), `expected text, got ${describe(v)}`);
		return undefined;
	}
	num(rec: Dict, path: string, key: string, required = false): number | undefined {
		if (!this.has(rec, path, key, required)) return undefined;
		const v = rec[key];
		if (isNum(v)) return v;
		this.fail(join(path, key), `expected a number, got ${describe(v)}`);
		return undefined;
	}
	bool(rec: Dict, path: string, key: string): boolean | undefined {
		if (!this.has(rec, path, key, false)) return undefined;
		const v = rec[key];
		if (typeof v === "boolean") return v;
		this.fail(join(path, key), `expected true or false, got ${describe(v)}`);
		return undefined;
	}
	oneOf<T extends string | number>(
		rec: Dict,
		path: string,
		key: string,
		allowed: readonly T[],
		required = false,
	): T | undefined {
		if (!this.has(rec, path, key, required)) return undefined;
		const v = rec[key];
		if (allowed.includes(v as T)) return v as T;
		this.fail(join(path, key), `expected one of ${allowed.join(", ")}; got ${describe(v)}`);
		return undefined;
	}
	pair(rec: Dict, path: string, key: string, required = false): Vec2 | undefined {
		if (!this.has(rec, path, key, required)) return undefined;
		const v = rec[key];
		if (Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1])) return [v[0], v[1]];
		this.fail(join(path, key), `expected a pair of numbers like [10, 20], got ${describe(v)}`);
		return undefined;
	}
	points(rec: Dict, path: string, key: string, min: number, required = false): Vec2[] | undefined {
		if (!this.has(rec, path, key, required)) return undefined;
		const v = rec[key];
		if (!Array.isArray(v)) {
			this.fail(join(path, key), `expected a list of [x, y] points, got ${describe(v)}`);
			return undefined;
		}
		const out: Vec2[] = [];
		let ok = true;
		v.forEach((p, i) => {
			if (Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1])) out.push([p[0], p[1]]);
			else {
				ok = false;
				this.fail(join(join(path, key), i), `expected [x, y], got ${describe(p)}`);
			}
		});
		if (ok && out.length < min) {
			this.fail(join(path, key), `needs at least ${min} points, has ${out.length}`);
			return undefined;
		}
		return ok ? out : undefined;
	}
	list(rec: Dict, path: string, key: string): unknown[] | undefined {
		if (rec[key] === undefined || rec[key] === null) return undefined;
		const v = rec[key];
		if (isList(v)) return v;
		this.fail(join(path, key), `expected a list, got ${describe(v)}`);
		return undefined;
	}
	map(rec: Dict, path: string, key: string): Dict | undefined {
		if (rec[key] === undefined || rec[key] === null) return undefined;
		const v = rec[key];
		if (isDict(v)) return v;
		this.fail(join(path, key), `expected a mapping, got ${describe(v)}`);
		return undefined;
	}
	/** Keys of `rec` that `known` and `ignored` do not name. */
	unknown(rec: Dict, known: ReadonlySet<string>, ignored?: ReadonlySet<string>): Dict {
		const out: Dict = {};
		for (const [k, v] of Object.entries(rec)) if (!known.has(k) && !ignored?.has(k)) out[k] = v;
		return out;
	}
}

interface Draft {
	path: string;
	rec: Dict;
	realId: Id;
	ref: string | undefined;
	label: string;
}

function labelOf(rec: Dict): string {
	for (const k of ["label", "text", "name"]) if (typeof rec[k] === "string") return rec[k].trim().toLowerCase();
	return "";
}

function readStyle(r: Reader, rec: Dict, path: string, base: Style, extra: Dict): Style {
	const style: Style = { ...base };
	const src = r.map(rec, path, "style");
	if (!src) return style;
	const stylePath = join(path, "style");
	const loose: Dict = {};
	for (const [key, value] of Object.entries(src)) {
		const field = STYLE_FROM_FILE.get(key);
		if (!field) {
			loose[key] = value;
			r.warn(join(stylePath, key), "unknown style key kept as passthrough");
			continue;
		}
		const kp = join(stylePath, key);
		const set = (ok: boolean, expected: string): void => {
			if (ok) (style as unknown as Dict)[field] = value;
			else r.fail(kp, `expected ${expected}; got ${describe(value)}`);
		};
		switch (field) {
			case "fillStyle":
				set(FILL_STYLES.includes(value as never), FILL_STYLES.join(", "));
				break;
			case "strokeStyle":
				set(STROKE_STYLES.includes(value as never), STROKE_STYLES.join(", "));
				break;
			case "roughness":
				set(ROUGHNESS.includes(value as never), "0, 1 or 2");
				break;
			case "fontFamily":
				set(FONTS.includes(value as never), FONTS.join(", "));
				break;
			case "textAlign":
				set(TEXT_ALIGNS.includes(value as never), TEXT_ALIGNS.join(", "));
				break;
			case "verticalAlign":
				set(VERTICAL_ALIGNS.includes(value as never), VERTICAL_ALIGNS.join(", "));
				break;
			case "stroke":
			case "fill":
			case "textColor":
				set(typeof value === "string", 'a colour like "#e03131" or transparent');
				break;
			default:
				set(isNum(value), "a number");
		}
	}
	if (Object.keys(loose).length > 0) extra.style = loose;
	return style;
}

function readData(r: Reader, rec: Dict, path: string, extraTop: Dict, extraStyle: Dict): Dict | undefined {
	const data: Dict = {};
	const given = r.map(rec, path, "data");
	if (given) Object.assign(data, given);
	const intent = r.str(rec, path, "intent");
	if (intent !== undefined && intent !== "") data.intent = intent;
	const extra: Dict = { ...extraTop };
	if (Object.keys(extraStyle).length > 0) Object.assign(extra, extraStyle);
	if (Object.keys(extra).length > 0) data[EXTRA_KEY] = extra;
	return Object.keys(data).length > 0 ? data : undefined;
}

/** Parse `.mewdraw` text into a scene; throws `MewdrawFormatError` listing every problem. */
export function parseMewdraw(text: string): ParsedMewdraw {
	const parsed = parseYaml(text);
	const r = new Reader(parsed);
	const root = parsed.value;
	if (!isDict(root))
		throw new MewdrawFormatError([{ path: "", message: "expected a mapping with a `mewdraw: 1` header" }]);

	const version = root.mewdraw;
	if (version === undefined || version === null)
		r.fail("mewdraw", `missing; start the file with "mewdraw: ${FORMAT_VERSION}"`);
	else if (version !== FORMAT_VERSION)
		r.fail("mewdraw", `unsupported version ${describe(version)}; this reader understands ${FORMAT_VERSION}`);
	for (const key of Object.keys(root)) if (!TOP_KEYS.has(key)) r.warn(key, "unknown top-level key ignored");

	const scene = createScene();
	let title = "";
	const meta = r.map(root, "", "meta");
	if (meta) {
		title = r.str(meta, "meta", "title") ?? "";
		const bg = r.str(meta, "meta", "background");
		if (bg !== undefined) scene.settings.background = bg;
		if (meta.grid === null) scene.settings.grid = null;
		else {
			const grid = r.num(meta, "meta", "grid");
			if (grid !== undefined) scene.settings.grid = grid;
		}
		const gridSize = r.num(meta, "meta", "grid_size");
		if (gridSize !== undefined) scene.settings.gridSize = gridSize;
	}

	// ----- assets
	const assetsIn = r.map(root, "", "assets");
	for (const [id, raw] of Object.entries(assetsIn ?? {})) {
		const path = join("assets", id);
		if (!isDict(raw)) {
			r.fail(path, `expected a mapping, got ${describe(raw)}`);
			continue;
		}
		const mime = r.oneOf(raw, path, "mime", MIMES, true);
		const size = r.pair(raw, path, "size");
		const data = r.str(raw, path, "data");
		const src = r.str(raw, path, "src");
		const hash = r.str(raw, path, "hash");
		if (data === undefined && (src === undefined || hash === undefined))
			r.fail(path, "needs `data`, or both `src` and `hash`");
		const icon = r.map(raw, path, "icon");
		if (!mime) continue;
		const asset: Asset = { id, mime, width: size?.[0] ?? 0, height: size?.[1] ?? 0 };
		if (data !== undefined) asset.data = data;
		if (src !== undefined) asset.src = src;
		if (hash !== undefined) asset.hash = hash;
		if (icon) {
			const key = r.str(icon, join(path, "icon"), "key", true);
			const pack = r.str(icon, join(path, "icon"), "pack", true);
			const license = r.str(icon, join(path, "icon"), "license", true);
			if (key !== undefined && pack !== undefined && license !== undefined)
				asset.source = { iconKey: key, packId: pack, license };
		}
		scene.assets[id] = asset;
	}

	// ----- first pass over elements: real ids and the names connectors may use
	const elementsIn = r.list(root, "", "elements") ?? [];
	const connectorsIn = r.list(root, "", "connectors") ?? [];
	const drafts: Draft[] = [];
	const byName = new Map<string, Id | null>();
	const realIds = new Set<Id>();
	const claim = (name: string, id: Id, path: string): void => {
		if (byName.has(name) && byName.get(name) !== id) r.fail(path, `id "${name}" is used twice`);
		byName.set(name, id);
	};
	elementsIn.forEach((raw, i) => {
		const path = join("elements", i);
		if (!isDict(raw)) {
			r.fail(path, `expected a mapping, got ${describe(raw)}`);
			return;
		}
		const id = r.str(raw, path, "id");
		const uid = r.str(raw, path, "uid");
		const realId = uid ?? id ?? newId();
		if (realIds.has(realId)) r.fail(path, `element id "${realId}" is used twice`);
		realIds.add(realId);
		if (id !== undefined) claim(id, realId, join(path, "id"));
		if (uid !== undefined && uid !== id) claim(uid, realId, join(path, "uid"));
		drafts.push({ path, rec: raw, realId, ref: id, label: labelOf(raw) });
	});
	const labelCount = new Map<string, number>();
	for (const d of drafts) if (d.label) labelCount.set(d.label, (labelCount.get(d.label) ?? 0) + 1);
	const resolve = (value: unknown, path: string): Id | undefined => {
		if (typeof value !== "string" || value === "") {
			r.fail(
				path,
				value === undefined || value === null ? "missing" : `expected the id of an element, got ${describe(value)}`,
			);
			return undefined;
		}
		const hit = byName.get(value);
		if (hit) return hit;
		const key = value.trim().toLowerCase();
		const byLabel = drafts.filter((d) => d.label === key);
		if (byLabel.length === 1) return byLabel[0]!.realId;
		r.fail(
			path,
			byLabel.length > 1
				? `"${value}" matches ${byLabel.length} elements by label; use an id`
				: `no element with id or label "${value}"`,
		);
		return undefined;
	};

	// ----- elements
	const built = new Map<Id, Element>();
	const order = new Map<Id, number>();
	const unplaced = new Set<Id>();
	const fitFrames = new Set<Id>();
	const unrouted = new Set<Id>();
	const typeOf = new Map<Id, string>();
	for (const d of drafts) typeOf.set(d.realId, typeof d.rec.type === "string" ? d.rec.type : "");

	drafts.forEach((d, i) => {
		const { rec, path, realId } = d;
		if (rec.type === "connector") {
			r.fail(join(path, "type"), "connectors go in the `connectors` list, not `elements`");
			return;
		}
		const type = r.oneOf(rec, path, "type", ELEMENT_TYPES, true);
		if (type === undefined) return;
		const extraTop = r.unknown(rec, ELEMENT_KNOWN);
		for (const k of Object.keys(extraTop)) r.warn(join(path, k), "unknown key kept as passthrough");
		const extraStyle: Dict = {};
		const style = readStyle(r, rec, path, typeStyle(type), extraStyle);
		const data = readData(r, rec, path, extraTop, extraStyle);

		const at = r.pair(rec, path, "at");
		let size = r.pair(rec, path, "size");
		const angle = r.num(rec, path, "angle") ?? 0;
		const z = r.num(rec, path, "z");
		order.set(realId, z ?? i);
		const frameRef = r.has(rec, path, "frame", false) ? resolve(rec.frame, join(path, "frame")) : undefined;
		if (frameRef !== undefined && typeOf.get(frameRef) !== "frame")
			r.fail(join(path, "frame"), `"${String(rec.frame)}" is not a frame`);
		const groupsIn = r.list(rec, path, "groups");
		const groupIds = (groupsIn ?? []).flatMap((g, gi) => {
			if (typeof g === "string") return [g];
			r.fail(join(join(path, "groups"), gi), `expected a group name, got ${describe(g)}`);
			return [];
		});
		const link = r.str(rec, path, "link");
		const base: ElementBase = {
			id: realId,
			x: at?.[0] ?? 0,
			y: at?.[1] ?? 0,
			w: size?.[0] ?? 0,
			h: size?.[1] ?? 0,
			angle,
			style,
			groupIds,
			locked: r.bool(rec, path, "locked") === true,
			version: r.num(rec, path, "version") ?? 1,
			...(frameRef !== undefined ? { frameId: frameRef } : {}),
			...(link !== undefined ? { link } : {}),
			...(data ? { data } : {}),
		};
		if (!at && type !== "freedraw") unplaced.add(realId);

		const labelText = r.str(rec, path, "label");
		const labelPos = r.oneOf(rec, path, "label_position", LABEL_POSITIONS);
		const label: Label | undefined =
			labelText === undefined ? undefined : labelPos ? { text: labelText, position: labelPos } : { text: labelText };
		let el: Element | undefined;
		switch (type) {
			case "shape": {
				const shape = r.oneOf(rec, path, "shape", SHAPES) ?? "rectangle";
				size ??= shape === "note" ? [160, 160] : [160, 80];
				el = { ...base, w: size[0], h: size[1], type: "shape", shape, ...(label ? { label } : {}) };
				break;
			}
			case "text": {
				const text = r.str(rec, path, "text") ?? labelText;
				if (text === undefined) r.fail(join(path, "text"), "missing");
				const autoSize = r.bool(rec, path, "auto_size") !== false;
				const t = text ?? "";
				const fit = size ? undefined : fitText(t, style);
				el = { ...base, w: size?.[0] ?? fit!.w, h: size?.[1] ?? fit!.h, type: "text", text: t, autoSize };
				break;
			}
			case "frame": {
				const name = r.str(rec, path, "name") ?? labelText ?? "";
				if (!size) fitFrames.add(realId);
				el = { ...base, w: size?.[0] ?? 320, h: size?.[1] ?? 200, type: "frame", name };
				break;
			}
			case "table": {
				const name = r.str(rec, path, "name") ?? labelText;
				if (name === undefined) r.fail(join(path, "name"), "missing");
				const schema = r.str(rec, path, "schema");
				const columns: TableColumn[] = [];
				(r.list(rec, path, "columns") ?? []).forEach((c, ci) => {
					const cp = join(join(path, "columns"), ci);
					if (!isDict(c)) {
						r.fail(cp, `expected a mapping, got ${describe(c)}`);
						return;
					}
					const cname = r.str(c, cp, "name", true);
					const col: TableColumn = { name: cname ?? "" };
					const dt = r.str(c, cp, "data_type");
					const key = r.oneOf(c, cp, "key", KEYS);
					const nullable = r.bool(c, cp, "nullable");
					const note = r.str(c, cp, "note");
					if (dt !== undefined) col.dataType = dt;
					if (key) col.key = key;
					if (nullable !== undefined) col.nullable = nullable;
					if (note !== undefined) col.note = note;
					columns.push(col);
				});
				size ??= [TABLE_MIN_W + 40, tableHeight(columns.length)];
				el = {
					...base,
					w: size[0],
					h: size[1],
					type: "table",
					name: name ?? "",
					...(schema !== undefined ? { schema } : {}),
					columns,
				};
				break;
			}
			case "image": {
				const assetId = r.str(rec, path, "asset", true);
				if (assetId !== undefined && !scene.assets[assetId])
					r.fail(join(path, "asset"), `no asset "${assetId}" under \`assets\``);
				const asset = assetId === undefined ? undefined : scene.assets[assetId];
				size ??=
					asset && asset.width > 0 && asset.height > 0 ? [96, Math.round((96 * asset.height) / asset.width)] : [96, 96];
				el = { ...base, w: size[0], h: size[1], type: "image", assetId: assetId ?? "", ...(label ? { label } : {}) };
				break;
			}
			case "freedraw": {
				const pts = r.points(rec, path, "points", 1, true);
				const pressures = (r.list(rec, path, "pressures") ?? []).filter(isNum);
				if (pts) {
					const n = normalizeLinear(pts);
					el = { ...base, x: n.x, y: n.y, w: n.w, h: n.h, type: "freedraw", points: n.points, pressures };
				}
				break;
			}
		}
		if (el) built.set(realId, el);
	});

	// ----- connectors
	const connectors: ConnectorElement[] = [];
	connectorsIn.forEach((raw, i) => {
		const path = join("connectors", i);
		if (!isDict(raw)) {
			r.fail(path, `expected a mapping, got ${describe(raw)}`);
			return;
		}
		const id = r.str(raw, path, "id");
		const uid = r.str(raw, path, "uid");
		const realId = uid ?? id ?? newId();
		if (realIds.has(realId)) r.fail(path, `element id "${realId}" is used twice`);
		realIds.add(realId);
		const extraTop = r.unknown(raw, CONNECTOR_KNOWN, IGNORED_CONNECTOR_KEYS);
		for (const k of Object.keys(extraTop)) r.warn(join(path, k), "unknown key kept as passthrough");

		const routeIn = r.points(raw, path, "route", 2);
		const routing = r.oneOf(raw, path, "routing", ROUTINGS) ?? (routeIn ? "straight" : "elbow");
		const extraStyle: Dict = {};
		const style = readStyle(r, raw, path, typeStyle("connector", routing), extraStyle);
		const data = readData(r, raw, path, extraTop, extraStyle);

		const end = (key: "from" | "to"): Binding | undefined => {
			const v = raw[key];
			const ep = join(path, key);
			if (v === undefined || v === null) return undefined;
			let rec: Dict;
			if (typeof v === "string") rec = { element: v };
			else if (isDict(v)) rec = v;
			else {
				r.fail(ep, `expected an element id or a mapping with \`element\`, got ${describe(v)}`);
				return undefined;
			}
			const target = resolve(rec.element, join(ep, "element"));
			const side = r.oneOf(rec, ep, "side", [...SIDES, "center"] as const);
			const gap = r.num(rec, ep, "gap");
			let anchor: Vec2 | undefined;
			if (rec.anchor === "floating") anchor = undefined;
			else if (rec.anchor !== undefined && rec.anchor !== null) anchor = r.pair(rec, ep, "anchor");
			else if (side) anchor = side === "center" ? [0.5, 0.5] : SIDE_ANCHOR[side];
			if (target === undefined) return undefined;
			return { elementId: target, gap: gap ?? BIND_GAP, ...(anchor ? { anchor } : {}) };
		};
		const start = end("from");
		const stop = end("to");
		if (!routeIn && raw.route === undefined) {
			for (const key of ["from", "to"] as const)
				if (raw[key] === undefined || raw[key] === null)
					r.fail(join(path, key), "missing (or give a `route` of at least two points)");
		}

		const startHead = r.oneOf(raw, path, "start_head", HEADS) ?? "none";
		const endHead = r.oneOf(raw, path, "end_head", HEADS) ?? "arrow";
		const labelText = r.str(raw, path, "label");
		const labelPos = r.oneOf(raw, path, "label_position", LABEL_POSITIONS);
		const label: Label | undefined =
			labelText === undefined ? undefined : labelPos ? { text: labelText, position: labelPos } : { text: labelText };
		const z = r.num(raw, path, "z");
		order.set(realId, z ?? elementsIn.length + i);
		const frameRef = r.has(raw, path, "frame", false) ? resolve(raw.frame, join(path, "frame")) : undefined;
		const groupIds = (r.list(raw, path, "groups") ?? []).filter((g): g is string => typeof g === "string");
		const link = r.str(raw, path, "link");
		const n = routeIn
			? normalizeLinear(routeIn)
			: {
					x: 0,
					y: 0,
					w: 0,
					h: 0,
					points: [
						[0, 0],
						[0, 0],
					] as Vec2[],
				};
		if (!routeIn) unrouted.add(realId);
		connectors.push({
			id: realId,
			type: "connector",
			x: n.x,
			y: n.y,
			w: n.w,
			h: n.h,
			points: n.points,
			routing,
			startHead,
			endHead,
			angle: r.num(raw, path, "angle") ?? 0,
			style,
			groupIds,
			locked: r.bool(raw, path, "locked") === true,
			version: r.num(raw, path, "version") ?? 1,
			...(start ? { start } : {}),
			...(stop ? { end: stop } : {}),
			...(label ? { label } : {}),
			...(frameRef !== undefined ? { frameId: frameRef } : {}),
			...(link !== undefined ? { link } : {}),
			...(data ? { data } : {}),
		});
	});

	// ----- slides
	const slides: Slide[] = [];
	(r.list(root, "", "slides") ?? []).slice(0, PRESENTATION_LIMITS.slides).forEach((raw, i) => {
		const path = join("slides", i);
		if (!isDict(raw)) {
			r.fail(path, `expected a mapping, got ${describe(raw)}`);
			return;
		}
		const frame = resolve(raw.frame, join(path, "frame"));
		if (frame === undefined) return;
		if (typeOf.get(frame) !== "frame") r.fail(join(path, "frame"), `"${String(raw.frame)}" is not a frame`);
		if (slides.some((s) => s.frameId === frame)) {
			r.warn(path, "a second slide for the same frame is ignored");
			return;
		}
		const slide: Slide = { frameId: frame };
		const notes = r.str(raw, path, "notes");
		if (notes) slide.notes = notes.slice(0, PRESENTATION_LIMITS.notes);
		const steps = (r.list(raw, path, "steps") ?? []).slice(0, PRESENTATION_LIMITS.steps).flatMap((s, si) => {
			const sp = join(join(path, "steps"), si);
			if (!isDict(s)) {
				r.fail(sp, `expected a mapping, got ${describe(s)}`);
				return [];
			}
			const show = (r.list(s, sp, "show") ?? [])
				.slice(0, PRESENTATION_LIMITS.stepIds)
				.map((v, vi) => resolve(v, join(join(sp, "show"), vi)))
				.filter((v): v is Id => v !== undefined);
			const effect = r.oneOf(s, sp, "effect", EFFECTS) ?? "fade";
			return show.length > 0 ? [{ ids: show, effect }] : [];
		});
		if (steps.length > 0) slide.steps = steps;
		slides.push(slide);
	});

	if (r.problems.length > 0) throw new MewdrawFormatError(r.problems);

	// ----- assemble: z order, positions, routes
	const all: Element[] = [...built.values(), ...connectors];
	const sorted = all
		.map((e, i) => ({ e, i }))
		.sort((a, b) => (order.get(a.e.id) ?? a.i) - (order.get(b.e.id) ?? b.i) || a.i - b.i)
		.map((x) => x.e);
	scene.elements = autoPlace({ elements: sorted, unplaced, fitFrames, unrouted });
	if (slides.length > 0) scene.presentation = { slides };
	return { scene, title, warnings: r.warnings };
}

/** Parse `.mewdraw` text into a scene; throws `MewdrawFormatError` listing every problem. */
export function fromMewdraw(text: string): Scene {
	return parseMewdraw(text).scene;
}
