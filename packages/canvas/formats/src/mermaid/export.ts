/**
 * Mewdraw scene -> Mermaid text. Pure string building, no Mermaid runtime.
 *
 * A scene whose only nodes are tables becomes an `erDiagram`; anything else becomes a `flowchart`, with frames as
 * subgraphs and tables as plain rectangles. Only connectors attached to nodes at both ends can be written down, and
 * only shapes, tables and frames carry over: text, images and freehand strokes have no Mermaid equivalent and are skipped.
 */
import {
	type ArrowHead,
	type ConnectorElement,
	type Element,
	type FrameElement,
	type ImageElement,
	type Scene,
	type ShapeElement,
	type Style,
	type TableElement,
	DEFAULT_STYLE,
} from "@opal/canvas-model";

type Node = ShapeElement | TableElement | ImageElement;

function quote(text: string): string {
	return `"${text.replace(/"/g, "#quot;").replace(/\r?\n/g, "<br/>")}"`;
}

function hex(color: string): string {
	return color.length === 9 ? color.slice(0, 7) : color;
}

const SHAPE_WRAPPERS: Partial<Record<ShapeElement["shape"], readonly [string, string]>> = {
	ellipse: ["((", "))"],
	diamond: ["{", "}"],
	hexagon: ["{{", "}}"],
	cylinder: ["[(", ")]"],
	parallelogram: ["[/", "/]"],
	note: [">", "]"],
};

const AT_SHAPE_NAMES: Partial<Record<ShapeElement["shape"], string>> = {
	triangle: "tri",
	document: "doc",
	cloud: "cloud",
};

/** "aws:amazon-athena" -> "amazon athena": the product name an icon hint searches for. A symbol-only variant (`-icon`) names the same product. */
function iconName(key: string): string {
	return key
		.slice(key.indexOf(":") + 1)
		.replace(/-icon$/, "")
		.replace(/[-_]+/g, " ");
}

function nodeText(id: string, el: Node, quoteLabel: (text: string) => string): string {
	// Mermaid requires a label token inside shape delimiters. A quoted space imports as an empty label.
	const label = quoteLabel((el.type === "table" ? el.name : el.label?.text) || " ");
	if (el.type === "table" || el.type === "image") return `${id}[${label}]`;
	const atName = AT_SHAPE_NAMES[el.shape];
	if (atName) return `${id}@{ shape: ${atName}, label: ${label} }`;
	const wrapper = SHAPE_WRAPPERS[el.shape];
	if (wrapper) return `${id}${wrapper[0]}${label}${wrapper[1]}`;
	if (el.style.radius > 0 && el.style.radius >= Math.min(el.w, el.h) / 2 - 0.5) return `${id}([${label}])`;
	if (el.style.radius > 0) return `${id}(${label})`;
	return `${id}[${label}]`;
}

function styleLine(id: string, style: Style, keepAlpha: boolean): string | null {
	const parts: string[] = [];
	if (style.fill !== "transparent") parts.push(`fill:${keepAlpha ? style.fill : hex(style.fill)}`);
	if (style.stroke !== DEFAULT_STYLE.stroke) parts.push(`stroke:${keepAlpha ? style.stroke : hex(style.stroke)}`);
	if (style.strokeWidth !== DEFAULT_STYLE.strokeWidth) parts.push(`stroke-width:${style.strokeWidth}px`);
	if (style.textColor !== DEFAULT_STYLE.textColor)
		parts.push(`color:${keepAlpha ? style.textColor : hex(style.textColor)}`);
	return parts.length > 0 ? `style ${id} ${parts.join(",")}` : null;
}

/** Arrow-head character on the Mermaid link token: `>` arrow, `x` cross, `o` circle. */
function headChar(head: ArrowHead, side: "start" | "end"): string {
	if (head === "none") return "";
	if (head === "bar") return "x";
	if (head === "circle-outline" || head === "dot") return "o";
	return side === "start" ? "<" : ">";
}

function linkToken(c: ConnectorElement): string {
	const start = headChar(c.startHead, "start");
	const end = headChar(c.endHead, "end");
	if (c.style.strokeStyle !== "solid") return `${start}-.-${end}`;
	if (c.style.strokeWidth >= 4) return end === "" ? `${start}===` : `${start}==${end}`;
	return end === "" ? `${start}---` : `${start}--${end}`;
}

function endpoints(scene: Scene, nodes: ReadonlyMap<string, unknown>): ConnectorElement[] {
	return scene.elements.filter(
		(el): el is ConnectorElement =>
			el.type === "connector" && !!el.start && !!el.end && nodes.has(el.start.elementId) && nodes.has(el.end.elementId),
	);
}

/** The editable flowchart panel supplies its own explicit icon names and node set. */
interface FlowchartOptions {
	iconHint: (node: ImageElement) => string | undefined;
}

function quotePortable(text: string): string {
	const escaped = text.replace(/[\r\n"#|%{}<>\\`]/g, (c) =>
		c === "\n" ? "<br/>" : c === '"' ? "#quot;" : `#${c.charCodeAt(0)};`,
	);
	return `"${escaped}"`;
}

function flowchart(scene: Scene, nodes: readonly Node[], options?: FlowchartOptions): string {
	const nodesById = new Map(nodes.map((n) => [n.id, n]));
	const ids = new Map<string, string>(nodes.map((n, i) => [n.id, `n${i + 1}`]));
	const connectors = endpoints(scene, nodesById);
	const quoteLabel = options ? quotePortable : quote;

	let across = 0;
	let down = 0;
	for (const c of connectors) {
		const a = nodesById.get(c.start!.elementId)!;
		const b = nodesById.get(c.end!.elementId)!;
		across += b.x + b.w / 2 - (a.x + a.w / 2);
		down += b.y + b.h / 2 - (a.y + a.h / 2);
	}
	let direction = down >= 0 ? "TB" : "BT";
	if (Math.abs(across) > Math.abs(down)) direction = across >= 0 ? "LR" : "RL";

	const frames = scene.elements.filter((el): el is FrameElement => el.type === "frame");
	const lines: string[] = [`flowchart ${direction}`];
	const frameIds = new Map(frames.map((f, i) => [f.id, `s${i + 1}`]));

	// A node or frame whose parent frame does not exist is treated as top level.
	const known = new Set(frames.map((f) => f.id));
	const parentOf = (el: Element): string | undefined =>
		el.frameId !== undefined && known.has(el.frameId) ? el.frameId : undefined;

	const hasNodes = (frame: FrameElement): boolean =>
		nodes.some((n) => parentOf(n) === frame.id) || frames.some((f) => parentOf(f) === frame.id && hasNodes(f));

	const ordered: Node[] | undefined = options && [];
	const emit = (parent: string | undefined, depth: number): void => {
		const pad = "  ".repeat(depth);
		for (const n of nodes) {
			if (parentOf(n) !== parent) continue;
			if (ordered) {
				ids.set(n.id, `n${ordered.length + 1}`);
				ordered.push(n);
			}
			lines.push(`${pad}${nodeText(ids.get(n.id)!, n, quoteLabel)}`);
		}
		for (const f of frames) {
			if (parentOf(f) !== parent || !hasNodes(f)) continue;
			lines.push(`${pad}subgraph ${frameIds.get(f.id)!}[${quoteLabel(f.name || " ")}]`);
			emit(f.id, depth + 1);
			lines.push(`${pad}end`);
		}
	};
	emit(undefined, 1);

	for (const c of connectors) {
		const label = c.label?.text ? `|${quoteLabel(c.label.text)}|` : "";
		lines.push(`  ${ids.get(c.start!.elementId)!} ${linkToken(c)}${label} ${ids.get(c.end!.elementId)!}`);
	}
	for (const n of ordered ?? nodes) {
		if (n.type === "image") continue;
		const line = styleLine(ids.get(n.id)!, n.style, options !== undefined);
		if (line) lines.push(`  ${line}`);
	}
	for (const n of ordered ?? nodes) {
		if (n.type !== "image") continue;
		const source = scene.assets[n.assetId]?.source;
		const hint = options ? options.iconHint(n) : source && iconName(source.iconKey);
		if (hint) lines.push(`  %% icon ${ids.get(n.id)!}: ${hint}`);
	}
	return `${lines.join("\n")}\n`;
}

/** Write a graph already scoped by the caller, including every image it explicitly supplied. */
export function toFlowchart(scene: Scene, options: FlowchartOptions): string {
	const nodes = scene.elements.filter(
		(el): el is Node => el.type === "shape" || el.type === "table" || el.type === "image",
	);
	if (!nodes.length) throw new Error("No flowchart nodes to read from the canvas.");
	return flowchart(scene, nodes, options);
}

const LEFT_TOKEN: Partial<Record<ArrowHead, string>> = {
	"zero-or-one": "|o",
	"one-or-many": "}|",
	"zero-or-many": "}o",
	many: "}o",
};
const RIGHT_TOKEN: Partial<Record<ArrowHead, string>> = {
	"zero-or-one": "o|",
	"one-or-many": "|{",
	"zero-or-many": "o{",
	many: "o{",
};

function erDiagram(scene: Scene, tables: TableElement[]): string {
	const used = new Set<string>();
	const ids = new Map<string, string>();
	for (const t of tables) {
		const base = t.name.replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "") || "entity";
		let id = base;
		for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
		used.add(id);
		ids.set(t.id, id);
	}
	const lines = ["erDiagram"];
	for (const t of tables) {
		const id = ids.get(t.id)!;
		const title = t.schema ? `${t.schema}.${t.name}` : t.name;
		const alias = title === id ? "" : `[${quote(title)}]`;
		if (t.columns.length === 0) {
			lines.push(`  ${id}${alias}`);
			continue;
		}
		lines.push(`  ${id}${alias} {`);
		for (const c of t.columns) {
			const type = (c.dataType ?? "").trim().replace(/\s+/g, "_") || "text";
			const name = c.name.trim().replace(/[^\w]+/g, "_") || "column";
			const key = c.key === "pk-fk" ? " PK, FK" : c.key ? ` ${c.key.toUpperCase()}` : "";
			const note = c.note ? ` "${c.note.replace(/"/g, "'")}"` : "";
			lines.push(`    ${type} ${name}${key}${note}`);
		}
		lines.push("  }");
	}
	for (const c of endpoints(scene, ids)) {
		const left = LEFT_TOKEN[c.startHead] ?? "||";
		const right = RIGHT_TOKEN[c.endHead] ?? "||";
		const line = c.style.strokeStyle === "solid" ? "--" : "..";
		const label = (c.label?.text ?? "").replace(/"/g, "'").replace(/\r?\n/g, " ");
		lines.push(`  ${ids.get(c.start!.elementId)!} ${left}${line}${right} ${ids.get(c.end!.elementId)!} : "${label}"`);
	}
	return `${lines.join("\n")}\n`;
}

/** Throws when the scene has no shape, table or captioned icon to draw. */
export function toMermaid(scene: Scene): string {
	const elements: readonly Element[] = scene.elements;
	const shapes = elements.filter((el): el is ShapeElement => el.type === "shape");
	const tables = elements.filter((el): el is TableElement => el.type === "table");
	// A captioned image from an icon pack is a diagram box with an icon, so it comes back out as a node.
	const icons = elements.filter(
		(el): el is ImageElement =>
			el.type === "image" && !!el.label?.text && scene.assets[el.assetId]?.source !== undefined,
	);
	if (shapes.length === 0 && tables.length === 0 && icons.length === 0)
		throw new Error("Nothing to export: Mermaid needs at least one shape or table");
	if (shapes.length === 0 && icons.length === 0) return erDiagram(scene, tables);
	return flowchart(
		scene,
		[...shapes, ...tables, ...icons].sort((a, b) => elements.indexOf(a) - elements.indexOf(b)),
	);
}
