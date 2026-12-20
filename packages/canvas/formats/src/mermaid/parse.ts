/**
 * Mermaid text parser for the two diagram families Mewdraw round-trips: `flowchart` / `graph` and `erDiagram`.
 * Pure and dependency-free (no Mermaid runtime, no layout); `import.ts` lays the result out with dagre.
 *
 * Supported flowchart syntax: directions, node shapes (`[]`, `()`, `([])`, `[[]]`, `[()]`, `(())`, `((()))`, `{}`, `{{}}`,
 * `[//]`, `[\\]`, `[/\\]`, `[\/]`, `>]` and `id@{ shape: ..., label: ... }`), quoted and markdown labels, `&` fan-out,
 * links (`-->`, `---`, `-.->`, `==>`, `--o`, `--x`, `<-->`, with `|text|` or inline `-- text -->` labels), subgraphs, `style`,
 * `classDef`, `class` and `:::`. `linkStyle`, `click`, `accTitle` and similar are ignored.
 * Supported ER syntax: entity blocks with `type name [PK|FK|UK] ["comment"]` rows, aliases and all cardinality markers.
 */
import type { ArrowHead, ShapeKind, TableColumn } from "@opal/canvas-model";

export type Direction = "TB" | "BT" | "LR" | "RL";

export interface NodeStyle {
	fill?: string;
	stroke?: string;
	strokeWidth?: number;
	color?: string;
}

export interface FlowNode {
	id: string;
	text: string;
	shape: ShapeKind;
	/** Corner radius for rectangle-like nodes (rounded and stadium shapes). 0 means sharp, `"pill"` means fully rounded. */
	radius: number | "pill";
	style: NodeStyle;
	subgraph?: string;
	/** True once a shape or label was given explicitly (a bare `A` reference does not override it). */
	defined: boolean;
}

export interface FlowEdge {
	from: string;
	to: string;
	label?: string;
	line: "solid" | "dotted" | "thick";
	startHead: ArrowHead;
	endHead: ArrowHead;
}

export interface FlowSubgraph {
	id: string;
	title: string;
	parent?: string;
}

export interface FlowGraph {
	kind: "flowchart";
	direction: Direction;
	nodes: FlowNode[];
	edges: FlowEdge[];
	subgraphs: FlowSubgraph[];
}

export interface ErEntity {
	name: string;
	alias?: string;
	columns: TableColumn[];
}

export interface ErRelation {
	from: string;
	to: string;
	fromHead: ArrowHead;
	toHead: ArrowHead;
	identifying: boolean;
	label: string;
}

export interface ErGraph {
	kind: "er";
	direction: Direction;
	entities: ErEntity[];
	relations: ErRelation[];
}

export type MermaidGraph = FlowGraph | ErGraph;

const NAMED_CODES: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'", nbsp: " " };

/** Label text: entity codes (`#quot;`, `#35;`), `<br/>` as newline, markdown backticks removed. */
export function cleanLabel(raw: string): string {
	let s = raw.trim();
	if (s.startsWith("`") && s.endsWith("`") && s.length >= 2) s = s.slice(1, -1);
	s = s.replace(/<br\s*\/?>/gi, "\n");
	s = s.replace(/#([A-Za-z]+|\d+);/g, (whole, code: string) => {
		if (/^\d+$/.test(code)) return String.fromCodePoint(Number(code));
		return NAMED_CODES[code] ?? whole;
	});
	return s.trim();
}

function unquote(raw: string): string {
	const s = raw.trim();
	return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

function stripComments(text: string, strict: boolean): string[] {
	let body = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	if (/^\s*---\s*\n/.test(body)) body = body.replace(/^\s*---\s*\n[\s\S]*?\n---\s*(?:\n|$)/, "");
	return body
		.split("\n")
		.map((l) => (l.trim().startsWith("%%") ? "" : l))
		.map((line) => {
			if (!strict) return line.replace(/\s%%.*$/, "");
			let quoted = false;
			for (let i = 0; i < line.length; i++) {
				if (line[i] === '"') quoted = !quoted;
				if (!quoted && i > 0 && line.startsWith("%%", i) && /\s/.test(line[i - 1]!)) return line.slice(0, i);
			}
			return line;
		});
}

/** In the editable flowchart panel a partial parse could silently delete nodes on replacement. */
export function parseMermaid(text: string, strictFlow = false): MermaidGraph {
	const lines = stripComments(text, strictFlow);
	const headerAt = lines.findIndex((l) => l.trim() !== "");
	if (headerAt < 0) throw new Error("Empty Mermaid diagram");
	const header = lines[headerAt]!.trim();
	const rest = lines.slice(headerAt + 1);
	if (strictFlow && !/^(?:flowchart|graph)(?:\s+(?:TB|TD|BT|RL|LR))?\s*(?:;.*)?$/.test(header))
		throw new Error("Expected a Mermaid flowchart or graph. Start with “flowchart LR” on its own line.");
	const flow = /^(?:flowchart(?:-elk)?|graph)\b\s*(TB|TD|BT|RL|LR)?\s*;?\s*(.*)$/.exec(header);
	if (flow) {
		const dir = flow[1] === "TD" ? "TB" : ((flow[1] as Direction | undefined) ?? "TB");
		return parseFlowchart(dir, flow[2] ? [flow[2], ...rest] : rest, strictFlow);
	}
	if (/^erDiagram\b/.test(header)) return parseEr(rest);
	const kind = header.split(/\s+/)[0];
	throw new Error(`Unsupported Mermaid diagram type "${kind}" (supported: flowchart, graph, erDiagram)`);
}

// ---------------------------------------------------------------------------------------------
// Flowchart
// ---------------------------------------------------------------------------------------------

interface Delimiter {
	open: string;
	close: string[];
	shape: ShapeKind;
	radius: number | "pill";
}

// Longest opener first so `(((` wins over `((` over `(`.
const DELIMITERS: Delimiter[] = [
	{ open: "(((", close: [")))"], shape: "ellipse", radius: 0 },
	{ open: "((", close: ["))"], shape: "ellipse", radius: 0 },
	{ open: "([", close: ["])"], shape: "rectangle", radius: "pill" },
	{ open: "(", close: [")"], shape: "rectangle", radius: 12 },
	{ open: "[[", close: ["]]"], shape: "rectangle", radius: 0 },
	{ open: "[(", close: [")]"], shape: "cylinder", radius: 0 },
	{ open: "[/", close: ["/]", "\\]"], shape: "parallelogram", radius: 0 },
	{ open: "[\\", close: ["\\]", "/]"], shape: "parallelogram", radius: 0 },
	{ open: "[", close: ["]"], shape: "rectangle", radius: 0 },
	{ open: "{{", close: ["}}"], shape: "hexagon", radius: 0 },
	{ open: "{", close: ["}"], shape: "diamond", radius: 0 },
	{ open: ">", close: ["]"], shape: "note", radius: 0 },
];

const AT_SHAPES: Record<string, { shape: ShapeKind; radius: number | "pill" }> = {
	rect: { shape: "rectangle", radius: 0 },
	rectangle: { shape: "rectangle", radius: 0 },
	rounded: { shape: "rectangle", radius: 12 },
	event: { shape: "rectangle", radius: 12 },
	stadium: { shape: "rectangle", radius: "pill" },
	pill: { shape: "rectangle", radius: "pill" },
	terminal: { shape: "rectangle", radius: "pill" },
	circle: { shape: "ellipse", radius: 0 },
	circ: { shape: "ellipse", radius: 0 },
	"sm-circ": { shape: "ellipse", radius: 0 },
	"dbl-circ": { shape: "ellipse", radius: 0 },
	"fr-circ": { shape: "ellipse", radius: 0 },
	ellipse: { shape: "ellipse", radius: 0 },
	diamond: { shape: "diamond", radius: 0 },
	decision: { shape: "diamond", radius: 0 },
	question: { shape: "diamond", radius: 0 },
	hex: { shape: "hexagon", radius: 0 },
	hexagon: { shape: "hexagon", radius: 0 },
	prepare: { shape: "hexagon", radius: 0 },
	cyl: { shape: "cylinder", radius: 0 },
	cylinder: { shape: "cylinder", radius: 0 },
	"h-cyl": { shape: "cylinder", radius: 0 },
	db: { shape: "cylinder", radius: 0 },
	database: { shape: "cylinder", radius: 0 },
	doc: { shape: "document", radius: 0 },
	document: { shape: "document", radius: 0 },
	"lin-doc": { shape: "document", radius: 0 },
	cloud: { shape: "cloud", radius: 0 },
	"lean-r": { shape: "parallelogram", radius: 0 },
	"lean-l": { shape: "parallelogram", radius: 0 },
	"in-out": { shape: "parallelogram", radius: 0 },
	"out-in": { shape: "parallelogram", radius: 0 },
	trap: { shape: "parallelogram", radius: 0 },
	"trap-b": { shape: "parallelogram", radius: 0 },
	"trap-t": { shape: "parallelogram", radius: 0 },
	odd: { shape: "note", radius: 0 },
	tri: { shape: "triangle", radius: 0 },
	triangle: { shape: "triangle", radius: 0 },
};

const ID = /[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/uy;

interface NodeRef {
	id: string;
	text?: string;
	shape?: ShapeKind;
	radius?: number | "pill";
	cls?: string;
}

/** Scanner over one statement. */
class Scanner {
	pos = 0;
	constructor(readonly s: string) {}

	skipSpace(): void {
		while (this.pos < this.s.length && /\s/.test(this.s[this.pos]!)) this.pos++;
	}

	sticky(re: RegExp): RegExpExecArray | null {
		re.lastIndex = this.pos;
		const m = re.exec(this.s);
		if (m) this.pos = re.lastIndex;
		return m;
	}

	get done(): boolean {
		return this.pos >= this.s.length;
	}
}

function readDelimited(sc: Scanner): { text: string; delimiter: Delimiter } | null {
	for (const d of DELIMITERS) {
		if (!sc.s.startsWith(d.open, sc.pos)) continue;
		const start = sc.pos + d.open.length;
		let text: string;
		let end: number;
		const trimmed = sc.s.slice(start).trimStart();
		const lead = sc.s.slice(start).length - trimmed.length;
		if (trimmed.startsWith('"')) {
			const quoteEnd = sc.s.indexOf('"', start + lead + 1);
			if (quoteEnd < 0) continue;
			text = sc.s.slice(start + lead + 1, quoteEnd);
			const after = sc.s.slice(quoteEnd + 1).trimStart();
			const closer = d.close.find((c) => after.startsWith(c));
			if (!closer) continue;
			end = sc.s.length - after.length + closer.length;
		} else {
			let best = -1;
			let bestLen = 0;
			for (const c of d.close) {
				const at = sc.s.indexOf(c, start);
				if (at >= 0 && (best < 0 || at < best)) {
					best = at;
					bestLen = c.length;
				}
			}
			if (best < 0) continue;
			text = sc.s.slice(start, best);
			end = best + bestLen;
		}
		sc.pos = end;
		return { text, delimiter: d };
	}
	return null;
}

function parseAtBlock(raw: string): { text?: string; shape?: ShapeKind; radius?: number | "pill" } {
	const out: { text?: string; shape?: ShapeKind; radius?: number | "pill" } = {};
	const label = /label\s*:\s*("(?:[^"\\]|\\.)*"|[^,}]+)/.exec(raw);
	if (label) out.text = unquote(label[1]!.trim());
	const shape = /shape\s*:\s*([\w-]+)/.exec(raw);
	const mapped = shape ? AT_SHAPES[shape[1]!] : undefined;
	if (mapped) {
		out.shape = mapped.shape;
		out.radius = mapped.radius;
	}
	return out;
}

function parseNodeRef(sc: Scanner, strict: boolean): NodeRef | null {
	const m = sc.sticky(ID);
	if (!m) return null;
	const ref: NodeRef = { id: m[0] };
	if (sc.s.startsWith("@{", sc.pos)) {
		if (strict) {
			const block = sc.sticky(/@\{((?:[^}"]|"[^"]*")*)\}/y);
			if (!block) throw new Error(`Incomplete shape on ${ref.id}.`);
			const props = new Scanner(block[1]!);
			const seen = new Set<string>();
			for (;;) {
				const pair = props.sticky(/\s*(shape|label)\s*:\s*("[^"]*"|[^,"]+)\s*/y);
				const key = pair?.[1];
				if (!key || seen.has(key))
					throw new Error(`Unsupported shape on ${ref.id}. For icons use “%% icon ${ref.id}: dbt”.`);
				seen.add(key);
				const value = unquote(pair[2]!);
				if (key === "label") ref.text = cleanLabel(value);
				else {
					if (!Object.hasOwn(AT_SHAPES, value)) throw new Error(`Unsupported shape “${value}” on ${ref.id}.`);
					Object.assign(ref, AT_SHAPES[value]!);
				}
				if (props.done) break;
				if (!props.sticky(/,/y)) throw new Error(`Expected a comma between shape properties on ${ref.id}.`);
			}
		} else {
			const close = sc.s.indexOf("}", sc.pos);
			if (close > 0) {
				Object.assign(ref, parseAtBlock(sc.s.slice(sc.pos + 2, close)));
				sc.pos = close + 1;
			}
		}
	} else {
		const d = readDelimited(sc);
		if (d) {
			ref.text = cleanLabel(d.text);
			ref.shape = d.delimiter.shape;
			ref.radius = d.delimiter.radius;
		}
	}
	const cls = sc.sticky(/:::([\w-]+)/y);
	if (cls) ref.cls = cls[1]!;
	return ref;
}

interface LinkToken {
	line: FlowEdge["line"];
	startHead: ArrowHead;
	endHead: ArrowHead;
	label?: string;
}

function headOf(ch: string | undefined): ArrowHead {
	if (ch === ">" || ch === "<") return "arrow";
	if (ch === "x") return "bar";
	if (ch === "o") return "circle-outline";
	return "none";
}

function lineKind(token: string): FlowEdge["line"] {
	if (token.startsWith("=")) return "thick";
	return token.includes(".") ? "dotted" : "solid";
}

function parseLink(sc: Scanner): LinkToken | null {
	const save = sc.pos;
	const prefix = /^[<xo]/.exec(sc.s.slice(sc.pos))?.[0];
	const afterPrefix = prefix && /^(?:--|==|-\.)/.test(sc.s.slice(sc.pos + 1)) ? sc.pos + 1 : sc.pos;
	const startHeadChar = afterPrefix > sc.pos ? prefix : undefined;
	const rest = sc.s.slice(afterPrefix);

	// Inline label form: `-- text -->`, `== text ==>`, `-. text .->`.
	const opener = /^(--|==|-\.)(?=\s)/.exec(rest);
	if (opener) {
		const after = rest.slice(opener[0].length);
		const closer = /\s((?:-{2,}|={2,}|\.+-)[>xo=-]?)(?=\s|$|[\p{L}\p{N}_"[({>])/u.exec(after);
		if (closer) {
			const token = closer[1]!;
			const label = cleanLabel(unquote(after.slice(0, closer.index).trim()));
			sc.pos = afterPrefix + opener[0].length + closer.index + closer[0].length;
			return {
				line: lineKind(opener[0] + token),
				startHead: headOf(startHeadChar),
				endHead: headOf(token[token.length - 1]),
				label,
			};
		}
	}

	const plain = /^(-{2,}[>xo-]?|={2,}[>xo=]?|-\.+-[>xo]?)/.exec(rest);
	if (!plain) {
		sc.pos = save;
		return null;
	}
	const token = plain[1]!;
	sc.pos = afterPrefix + token.length;
	const link: LinkToken = {
		line: lineKind(token),
		startHead: headOf(startHeadChar),
		endHead: headOf(token[token.length - 1]),
	};
	const pipe = sc.sticky(/\s*\|([^|]*)\|/y);
	if (pipe) link.label = cleanLabel(unquote(pipe[1]!.trim()));
	return link;
}

function parseProps(raw: string, strict: boolean): NodeStyle {
	const style: NodeStyle = {};
	for (const part of raw.split(",")) {
		const i = part.indexOf(":");
		if (
			strict &&
			!/^(?:\s*(?:fill|stroke|color)\s*:\s*(?:#[\da-fA-F]{3,4}|#[\da-fA-F]{6}(?:[\da-fA-F]{2})?|none|transparent)|\s*stroke-width\s*:\s*\d+(?:\.\d+)?(?:e[+-]?\d+)?(?:px)?)\s*$/.test(
				part,
			)
		)
			throw new Error(`Unsupported flowchart style: ${part.trim().slice(0, 100)}. Use hex colors and stroke-width.`);
		if (i < 0) continue;
		const key = part.slice(0, i).trim();
		const value = part.slice(i + 1).trim();
		if (key === "fill") style.fill = value;
		else if (key === "stroke") style.stroke = value;
		else if (key === "color") style.color = value;
		else if (key === "stroke-width") {
			const n = Number.parseFloat(value);
			if (Number.isFinite(n)) style.strokeWidth = n;
		}
	}
	return style;
}

function parseFlowchart(direction: Direction, lines: string[], strict: boolean): FlowGraph {
	const graph: FlowGraph = { kind: "flowchart", direction, nodes: [], edges: [], subgraphs: [] };
	const nodes = new Map<string, FlowNode>();
	const classes = new Map<string, NodeStyle>();
	const classOf = new Map<string, string[]>();
	const styles = strict ? new Map<string, NodeStyle>() : undefined;
	const stack: string[] = [];

	const touch = (ref: NodeRef): FlowNode => {
		let node = nodes.get(ref.id);
		if (!node) {
			if (strict && graph.nodes.length >= 150) throw new Error("Flowcharts support up to 150 nodes.");
			node = { id: ref.id, text: ref.id, shape: "rectangle", radius: 0, style: {}, defined: false };
			nodes.set(ref.id, node);
			graph.nodes.push(node);
		}
		if (ref.shape !== undefined || ref.text !== undefined) {
			if (ref.text !== undefined) node.text = ref.text;
			if (ref.shape !== undefined) {
				node.shape = ref.shape;
				node.radius = ref.radius ?? 0;
			}
			node.defined = true;
		}
		const inner = stack[stack.length - 1];
		if (inner && node.subgraph === undefined) node.subgraph = inner;
		if (ref.cls) classOf.set(ref.id, [...(classOf.get(ref.id) ?? []), ref.cls]);
		return node;
	};

	const parseGroup = (sc: Scanner): NodeRef[] | null => {
		const group: NodeRef[] = [];
		for (;;) {
			sc.skipSpace();
			const ref = parseNodeRef(sc, strict);
			if (!ref) return !strict && group.length > 0 ? group : null;
			group.push(ref);
			sc.skipSpace();
			if (!sc.sticky(/&/y)) return group;
		}
	};

	const statement = (raw: string): void => {
		const s = raw.trim();
		if (s === "") return;
		const unsupported = () => {
			if (strict) throw new Error(`Unsupported or incomplete flowchart statement: ${s.slice(0, 100)}`);
		};
		let m: RegExpExecArray | null;
		if ((m = /^subgraph\s+(.*)$/.exec(s))) {
			const body = m[1]!.trim();
			const withId = /^([^\s[\]"]+)\s*\[(.*)\]$/.exec(body);
			let id: string;
			let title: string;
			if (withId) {
				id = withId[1]!;
				title = cleanLabel(unquote(withId[2]!));
			} else {
				title = cleanLabel(unquote(body));
				id = /^[\p{L}\p{N}_-]+$/u.test(body) ? body : `subgraph${graph.subgraphs.length + 1}`;
			}
			if (strict) {
				if (stack.length) throw new Error("Nested subgraphs are not supported.");
				if (graph.subgraphs.length >= 30) throw new Error("Flowcharts support up to 30 subgraphs.");
				if (graph.subgraphs.some((g) => g.id === id)) throw new Error(`Duplicate subgraph: ${id}`);
			}
			const parent = stack[stack.length - 1];
			graph.subgraphs.push({ id, title, ...(parent ? { parent } : {}) });
			stack.push(id);
			return;
		}
		if (s === "end") {
			if (!stack.length) return unsupported();
			stack.pop();
			return;
		}
		if (/^(direction|linkStyle|click|accTitle|accDescr|interpolate)\b/.test(s)) return unsupported();
		if ((m = /^style\s+(\S+)\s+(.+)$/.exec(s))) {
			const id = m[1]!;
			const props = parseProps(m[2]!, strict);
			if (styles) styles.set(id, { ...styles.get(id), ...props });
			else Object.assign((nodes.get(id) ?? touch({ id })).style, props);
			return;
		}
		if ((m = /^classDef\s+(\S+)\s+(.+)$/.exec(s))) {
			const names = m[1]!.split(",");
			if (strict && names.includes("default")) return unsupported();
			const props = parseProps(m[2]!, strict);
			for (const name of names) classes.set(name, { ...classes.get(name), ...props });
			return;
		}
		if ((m = /^class\s+(\S+)\s+(\S+)$/.exec(s))) {
			for (const id of m[1]!.split(",")) classOf.set(id, [...(classOf.get(id) ?? []), m[2]!]);
			return;
		}

		const sc = new Scanner(s);
		const left = parseGroup(sc);
		if (!left) return unsupported();
		let lefts = left.map(touch);
		for (;;) {
			sc.skipSpace();
			if (sc.done) return;
			const link = parseLink(sc);
			if (!link) return unsupported();
			const right = parseGroup(sc);
			if (!right) return unsupported();
			if (strict && graph.edges.length + lefts.length * right.length > 300)
				throw new Error("Flowcharts support up to 300 connectors, including fan-out.");
			const rights = right.map(touch);
			for (const a of lefts) {
				for (const b of rights) {
					graph.edges.push({
						from: a.id,
						to: b.id,
						line: link.line,
						startHead: link.startHead,
						endHead: link.endHead,
						...(link.label ? { label: link.label } : {}),
					});
				}
			}
			lefts = rights;
		}
	};

	for (const line of lines) for (const part of splitStatements(line)) statement(part);

	if (styles) {
		for (const [id, style] of styles) {
			const node = nodes.get(id);
			if (!node) throw new Error(`Style refers to unknown node “${id}”.`);
			node.style = style;
		}
	}
	for (const [id, names] of classOf) {
		const node = nodes.get(id);
		if (strict && !node) throw new Error(`Class refers to unknown node “${id}”.`);
		if (node)
			for (const name of names) {
				if (strict && !classes.has(name)) throw new Error(`Unknown class “${name}”.`);
				node.style = { ...classes.get(name), ...node.style };
			}
	}
	// Edges that point at a subgraph id cannot be represented; drop them together with the pseudo nodes.
	const subgraphIds = graph.subgraphs.map((g) => g.id);
	if (strict) {
		if (stack.length) throw new Error(`Missing “end” for subgraph ${stack[0]}.`);
		if (subgraphIds.some((id) => nodes.has(id)))
			throw new Error("Connect to a node inside a subgraph, not to the subgraph itself.");
		if (subgraphIds.some((id) => !graph.nodes.some((node) => node.subgraph === id)))
			throw new Error("Each subgraph must contain a node.");
	}
	graph.nodes = graph.nodes.filter((n) => !(subgraphIds.includes(n.id) && !n.defined));
	graph.edges = graph.edges.filter((e) => !subgraphIds.includes(e.from) && !subgraphIds.includes(e.to));
	return graph;
}

/** Split a line at `;` outside quotes and brackets. */
function splitStatements(line: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let quote = false;
	let start = 0;
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		if (c === '"') quote = !quote;
		else if (!quote) {
			if ("([{".includes(c)) depth++;
			else if (")]}".includes(c)) depth = Math.max(0, depth - 1);
			else if (c === ";" && depth === 0) {
				out.push(line.slice(start, i));
				start = i + 1;
			}
		}
	}
	out.push(line.slice(start));
	return out;
}

// ---------------------------------------------------------------------------------------------
// Entity-relationship
// ---------------------------------------------------------------------------------------------

const LEFT_HEADS: Record<string, ArrowHead> = {
	"||": "one-only",
	"|o": "zero-or-one",
	"}o": "zero-or-many",
	"}|": "one-or-many",
};
const RIGHT_HEADS: Record<string, ArrowHead> = {
	"||": "one-only",
	"o|": "zero-or-one",
	"o{": "zero-or-many",
	"|{": "one-or-many",
};

function parseEr(lines: string[]): ErGraph {
	const graph: ErGraph = { kind: "er", direction: "TB", entities: [], relations: [] };
	const entities = new Map<string, ErEntity>();
	const entity = (name: string): ErEntity => {
		let e = entities.get(name);
		if (!e) {
			e = { name, columns: [] };
			entities.set(name, e);
			graph.entities.push(e);
		}
		return e;
	};
	const ENTITY = String.raw`("[^"]+"|[\w-]+)`;
	const relation = new RegExp(
		`^${ENTITY}(?:\\[[^\\]]*\\])?\\s+([|}][|o])\\s*(--|\\.\\.)\\s*([|o][|{])\\s+${ENTITY}(?:\\[[^\\]]*\\])?\\s*:\\s*(.*)$`,
	);
	let current: ErEntity | null = null;
	for (const raw of lines) {
		const line = raw.trim();
		if (line === "") continue;
		if (current) {
			if (line === "}") {
				current = null;
				continue;
			}
			const col = /^(\S+)\s+(\S+)(?:\s+((?:PK|FK|UK)(?:\s*,\s*(?:PK|FK|UK))*))?(?:\s+"([^"]*)")?\s*$/.exec(line);
			if (col) {
				const keys = (col[3] ?? "").toUpperCase();
				const column: TableColumn = { name: col[2]!, dataType: col[1]! };
				if (keys.includes("PK") && keys.includes("FK")) column.key = "pk-fk";
				else if (keys.includes("PK")) column.key = "pk";
				else if (keys.includes("FK")) column.key = "fk";
				if (col[4]) column.note = col[4];
				current.columns.push(column);
			}
			continue;
		}
		let m: RegExpExecArray | null;
		if ((m = /^direction\s+(TB|TD|BT|LR|RL)$/.exec(line))) {
			graph.direction = m[1] === "TD" ? "TB" : (m[1] as Direction);
			continue;
		}
		if ((m = relation.exec(line))) {
			const from = unquote(m[1]!);
			const to = unquote(m[5]!);
			entity(from);
			entity(to);
			graph.relations.push({
				from,
				to,
				fromHead: LEFT_HEADS[m[2]!] ?? "one-only",
				toHead: RIGHT_HEADS[m[4]!] ?? "one-only",
				identifying: m[3] === "--",
				label: cleanLabel(unquote(m[6]!)),
			});
			continue;
		}
		if ((m = new RegExp(`^${ENTITY}(?:\\s*\\[\\s*"?([^"\\]]*)"?\\s*\\])?\\s*(\\{)?\\s*(\\})?$`).exec(line))) {
			const e = entity(unquote(m[1]!));
			if (m[2]) e.alias = m[2].trim();
			if (m[3] && !m[4]) current = e;
		}
	}
	return graph;
}
