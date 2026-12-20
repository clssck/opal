/** Scene to `.mewdraw` text: the native file, written so a person or an agent can read the drawing without drawing it. */
import {
	absolutePoints,
	sceneBounds,
	unrotatedBox,
	type Asset,
	type ConnectorElement,
	type Element,
	type FreedrawElement,
	type Id,
	type Scene,
	type Style,
} from "@opal/canvas-model";
import { TABLE_HEADER_H, connectorLabelAnchor, sceneToLocal, tableRowHeight } from "@opal/canvas-render";
import { DEFAULT_STYLE } from "@opal/canvas-model";
import { type BoardComment, type Dict, derive, directionOf } from "./derive";
import { FORMAT_VERSION, STYLE_KEYS, assignRefs, rounder, typeStyle, type AttachSide, type Rounder } from "./shared";
import { dumpYaml } from "./yaml";

export interface ToMewdrawOptions {
	/** Board name, written to `meta.title`. */
	title?: string;
	/** Comment threads of the board; they appear under `meaning.comments`. */
	comments?: readonly BoardComment[];
	/** Decimals kept for coordinates and sizes (default 2); `"exact"` keeps every digit. */
	precision?: number | "exact";
	/** Write the derived sections `graph`, `layout` and `meaning` (default true). */
	derived?: boolean;
}

/** Key under which unknown file keys are kept in `Element.data` so they survive a round trip. */
export const EXTRA_KEY = "$extra";

function fullStyle(style: Readonly<Style>): Dict {
	const out: Dict = {};
	for (const key of Object.keys(STYLE_KEYS) as (keyof Style)[]) out[STYLE_KEYS[key]] = style[key];
	return out;
}

function styleRecord(style: Style, base: Style): Dict {
	const out: Dict = {};
	for (const key of Object.keys(STYLE_KEYS) as (keyof Style)[])
		if (style[key] !== base[key]) out[STYLE_KEYS[key]] = style[key];
	return out;
}

function sideOf(
	target: Element,
	anchor: readonly [number, number] | undefined,
	point: readonly [number, number],
): AttachSide {
	if (anchor) {
		const [ax, ay] = anchor;
		if (ax <= 0) return "left";
		if (ax >= 1) return "right";
		if (ay <= 0) return "top";
		if (ay >= 1) return "bottom";
		return "center";
	}
	const [lx, ly] = sceneToLocal(target, point[0], point[1]);
	const nx = (lx - target.w / 2) / Math.max(target.w / 2, 1e-9);
	const ny = (ly - target.h / 2) / Math.max(target.h / 2, 1e-9);
	if (Math.abs(nx) >= Math.abs(ny)) return nx >= 0 ? "right" : "left";
	return ny >= 0 ? "bottom" : "top";
}

interface Ctx {
	scene: Scene;
	refs: ReadonlyMap<Id, string>;
	byId: ReadonlyMap<Id, Element>;
	round: Rounder;
	/** Rounds fractions and angles: four decimals, or all digits when exact. */
	fine: Rounder;
	/** Rounds values that are derived, not authored: always two decimals. */
	shown: Rounder;
}

function endpoint(c: ConnectorElement, which: "start" | "end", ctx: Ctx): Dict | undefined {
	const b = c[which];
	const target = b && ctx.byId.get(b.elementId);
	if (!b || !target) return undefined;
	const abs = absolutePoints(c);
	const p = which === "start" ? abs[0]! : abs[abs.length - 1]!;
	const out: Dict = { element: ctx.refs.get(target.id), side: sideOf(target, b.anchor, p) };
	out.anchor = b.anchor ? [ctx.fine(b.anchor[0]), ctx.fine(b.anchor[1])] : "floating";
	out.gap = b.gap;
	out.point = [ctx.shown(p[0]), ctx.shown(p[1])];
	if (target.type === "table" && b.anchor) {
		const row = Math.floor((b.anchor[1] * target.h - TABLE_HEADER_H) / tableRowHeight(target));
		const name = target.columns[row]?.name;
		if (name !== undefined) out.row = name;
	}
	return out;
}

/** Fields every element and connector shares. */
function common(el: Element, z: number, ctx: Ctx, rec: Dict): void {
	if (z >= 0) rec.z = z;
	if (el.frameId && ctx.refs.has(el.frameId)) rec.frame = ctx.refs.get(el.frameId);
	if (el.groupIds.length > 0) rec.groups = el.groupIds;
	if (el.locked) rec.locked = true;
	if (el.link !== undefined) rec.link = el.link;
	if (el.version !== 1) rec.version = el.version;
	const data = { ...el.data };
	const intent = data.intent;
	if (typeof intent === "string") {
		rec.intent = intent;
		delete data.intent;
	}
	const extra = data[EXTRA_KEY];
	delete data[EXTRA_KEY];
	if (el.type === "connector" || el.type === "freedraw") {
		const delta = styleRecord(el.style, typeStyle(el.type, el.type === "connector" ? el.routing : undefined));
		if (Object.keys(delta).length > 0) rec.style = delta;
	} else {
		const delta = styleRecord(el.style, typeStyle(el.type));
		if (Object.keys(delta).length > 0) rec.style = delta;
	}
	if (Object.keys(data).length > 0) rec.data = data;
	if (extra && typeof extra === "object") {
		const { style: looseStyle, ...top } = extra as Dict;
		if (looseStyle && typeof looseStyle === "object")
			rec.style = { ...(rec.style as Dict | undefined), ...(looseStyle as Dict) };
		Object.assign(rec, top);
	}
}

function linear(el: FreedrawElement, ctx: Ctx): [number, number][] {
	return absolutePoints(el).map(([x, y]) => [ctx.round(x), ctx.round(y)]);
}

function elementRecord(el: Exclude<Element, ConnectorElement>, z: number, ctx: Ctx, assets: Scene["assets"]): Dict {
	const rec: Dict = { id: ctx.refs.get(el.id), uid: el.id, type: el.type };
	switch (el.type) {
		case "shape":
			rec.shape = el.shape;
			if (el.label) {
				rec.label = el.label.text;
				if (el.label.position) rec.label_position = el.label.position;
			}
			break;
		case "text":
			rec.text = el.text;
			if (!el.autoSize) rec.auto_size = false;
			break;
		case "frame":
			rec.name = el.name;
			break;
		case "table":
			rec.name = el.name;
			if (el.schema !== undefined) rec.schema = el.schema;
			rec.columns = el.columns.map((c) => {
				const col: Dict = { name: c.name };
				if (c.dataType !== undefined) col.data_type = c.dataType;
				if (c.key !== undefined) col.key = c.key;
				if (c.nullable !== undefined) col.nullable = c.nullable;
				if (c.note !== undefined) col.note = c.note;
				return col;
			});
			break;
		case "image": {
			rec.asset = el.assetId;
			const source = assets[el.assetId]?.source;
			if (source) rec.icon = `${source.packId}/${source.iconKey}`;
			if (el.label) {
				rec.label = el.label.text;
				if (el.label.position) rec.label_position = el.label.position;
			}
			break;
		}
		case "freedraw":
			break;
	}
	const box = unrotatedBox(el);
	if (el.type === "freedraw") {
		rec.at = [ctx.round(box.x), ctx.round(box.y)];
		rec.size = [ctx.round(box.w), ctx.round(box.h)];
		rec.points = linear(el, ctx);
		if (el.pressures.length > 0) rec.pressures = el.pressures.map((p) => ctx.fine(p));
	} else {
		rec.at = [ctx.round(el.x), ctx.round(el.y)];
		rec.size = [ctx.round(el.w), ctx.round(el.h)];
	}
	if (el.angle !== 0) rec.angle = ctx.fine(el.angle);
	common(el, z, ctx, rec);
	return rec;
}

function connectorRecord(c: ConnectorElement, z: number, ctx: Ctx): Dict {
	const rec: Dict = { id: ctx.refs.get(c.id), uid: c.id };
	const from = endpoint(c, "start", ctx);
	const to = endpoint(c, "end", ctx);
	if (from) rec.from = from;
	if (to) rec.to = to;
	rec.routing = c.routing;
	rec.route = absolutePoints(c).map(([x, y]) => [ctx.round(x), ctx.round(y)]);
	rec.start_head = c.startHead;
	rec.end_head = c.endHead;
	rec.direction = directionOf(c);
	if (c.label) {
		rec.label = c.label.text;
		if (c.label.position) rec.label_position = c.label.position;
		const at = connectorLabelAnchor(c).point;
		rec.label_at = [ctx.shown(at[0]), ctx.shown(at[1])];
	}
	if (c.style.strokeStyle !== "solid") rec.dashed = true;
	if (c.angle !== 0) rec.angle = ctx.fine(c.angle);
	common(c, z, ctx, rec);
	return rec;
}

function assetRecord(a: Asset): Dict {
	const rec: Dict = { mime: a.mime, size: [a.width, a.height] };
	if (a.data !== undefined) rec.data = a.data;
	if (a.src !== undefined) rec.src = a.src;
	if (a.hash !== undefined) rec.hash = a.hash;
	if (a.source) rec.icon = { key: a.source.iconKey, pack: a.source.packId, license: a.source.license };
	return rec;
}

function header(title: string, scene: Scene, graph: Dict | undefined): string {
	const counts = new Map<string, number>();
	for (const e of scene.elements) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
	const list = [...counts].map(([t, n]) => `${n} ${t}`).join(", ") || "empty";
	const lines = [
		`# Mewdraw board${title ? ` "${title.replace(/\s+/g, " ")}"` : ""}: ${scene.elements.length} elements (${list}).`,
	];
	if (graph) {
		const names = (key: string): string => ((graph[key] as (string | null)[]) ?? []).slice(0, 6).join(", ") || "none";
		lines.push(`# Starts at: ${names("entry")}. Ends at: ${names("exit")}.`);
	}
	lines.push(
		"# Read elements and connectors (the source of truth); graph, layout and meaning are derived and recomputed on import.",
	);
	return `${lines.join("\n")}\n`;
}

/** The scene as `.mewdraw` text. */
export function toMewdraw(scene: Scene, options: ToMewdrawOptions = {}): string {
	const precision = options.precision ?? 2;
	const round = rounder(precision);
	const fine = precision === "exact" ? round : rounder(4);
	const refs = assignRefs(scene.elements);
	const shown = rounder(2);
	const ctx: Ctx = { scene, refs, byId: new Map(scene.elements.map((e) => [e.id, e])), round, fine, shown };

	const elements: Dict[] = [];
	const connectors: Dict[] = [];
	scene.elements.forEach((el, z) => {
		if (el.type === "connector") connectors.push(connectorRecord(el, z, ctx));
		else elements.push(elementRecord(el, z, ctx, scene.assets));
	});

	const counts: Dict = { total: scene.elements.length };
	for (const e of scene.elements) counts[e.type] = ((counts[e.type] as number | undefined) ?? 0) + 1;
	const box = sceneBounds(scene.elements);
	const meta: Dict = {
		title: options.title ?? "",
		units: "px",
		coordinates:
			"origin top-left, x grows right, y grows down; at and size describe the box before rotation; angle is in radians, clockwise, about the box centre",
		...(box ? { bounds: [shown(box.x), shown(box.y), shown(box.w), shown(box.h)] } : {}),
		counts,
		background: scene.settings.background,
		grid: scene.settings.grid,
		...(scene.settings.gridSize !== undefined ? { grid_size: scene.settings.gridSize } : {}),
		style_defaults: fullStyle(DEFAULT_STYLE),
	};

	const doc: Dict = { mewdraw: FORMAT_VERSION, meta, elements, connectors };
	if (Object.keys(scene.assets).length > 0)
		doc.assets = Object.fromEntries(Object.entries(scene.assets).map(([id, a]) => [id, assetRecord(a)]));
	if (scene.presentation) {
		// Slides and steps that point at deleted elements cannot be read back; leave them out.
		const slides = scene.presentation.slides
			.filter((s) => ctx.byId.get(s.frameId)?.type === "frame")
			.map((s) => {
				const rec: Dict = { frame: refs.get(s.frameId) };
				if (s.notes) rec.notes = s.notes;
				const steps = (s.steps ?? [])
					.map((st) => ({ show: st.ids.flatMap((id) => refs.get(id) ?? []), effect: st.effect }))
					.filter((st) => st.show.length > 0);
				if (steps.length > 0) rec.steps = steps;
				return rec;
			});
		if (slides.length > 0) doc.slides = slides;
	}

	let graph: Dict | undefined;
	if (options.derived !== false) {
		const d = derive({ scene, refs, comments: options.comments ?? [], round: shown });
		graph = d.graph;
		meta.derived = ["graph", "layout", "meaning"];
		doc.graph = d.graph;
		doc.layout = d.layout;
		doc.meaning = d.meaning;
	}
	return header(options.title ?? "", scene, graph) + dumpYaml(doc);
}
