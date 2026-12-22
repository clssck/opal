/**
 * YAML reading and writing for `.mewdraw` files.
 *
 * Reading uses the YAML 1.2 core schema (so `no`, `on`, `1e3` keep the type the author meant) and records the
 * source line of every value, so validation errors can say where. Writing emits short records in flow style
 * (`at: [120, 340]`) and quotes every string a YAML 1.1 or 1.2 reader could take for a number, boolean or null.
 */
import {
	COLLECTION_STYLE,
	CORE_SCHEMA,
	DEFAULT_SCALAR_STYLE_RULES,
	EVENT_ID,
	SCALAR_STYLE,
	YAMLException,
	getScalarValue,
	jsToAst,
	load,
	parseEvents,
	present,
	type Node,
	type ScalarLayout,
} from "js-yaml";

export interface Problem {
	/** Document path, e.g. `connectors[3].to`. Empty for the document itself. */
	path: string;
	message: string;
	/** 1-based source line of the path (or of its nearest existing parent), when known. */
	line?: number;
}

export function formatProblem(p: Problem): string {
	const where = p.path === "" ? "document" : p.path;
	return `${where}: ${p.message}${p.line === undefined ? "" : `; line ${p.line}`}`;
}

export class MewdrawFormatError extends Error {
	constructor(readonly problems: readonly Problem[]) {
		const shown = problems.slice(0, 25).map(formatProblem);
		if (problems.length > shown.length) shown.push(`… and ${problems.length - shown.length} more`);
		super(
			`Not a valid Mewdraw file (${problems.length} problem${problems.length === 1 ? "" : "s"}):\n${shown.join("\n")}`,
		);
		this.name = "MewdrawFormatError";
	}
}

export interface Parsed {
	value: unknown;
	/** Line (1-based) of a document path such as `elements[2].at`; resolves to the nearest parent that exists. */
	lineOf(path: string): number | undefined;
}

/** Offsets of the first character of every line. */
function lineStarts(text: string): number[] {
	const starts = [0];
	for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
	return starts;
}

function lineAt(starts: readonly number[], offset: number): number {
	let lo = 0;
	let hi = starts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (starts[mid]! <= offset) lo = mid;
		else hi = mid - 1;
	}
	return lo + 1;
}

interface Frame {
	path: string;
	kind: "seq" | "map";
	count: number;
	key: string | null;
}

/** Path to line table from the parser's event stream. */
function pathLines(text: string): Map<string, number> {
	const lines = new Map<string, number>();
	const starts = lineStarts(text);
	const stack: Frame[] = [];
	for (const e of parseEvents(text, {})) {
		if (e.type === EVENT_ID.POP) {
			stack.pop();
			continue;
		}
		if (e.type === EVENT_ID.DOCUMENT) continue;
		const parent = stack[stack.length - 1];
		const offset = e.type === EVENT_ID.ALIAS ? e.anchorStart : e.type === EVENT_ID.SCALAR ? e.valueStart : e.start;
		if (parent?.kind === "map" && parent.key === null) {
			// A mapping key: remember it; its line is the line of the entry.
			parent.key = e.type === EVENT_ID.SCALAR ? getScalarValue(text, e) : "?";
			lines.set(childPath(parent.path, parent.key, false), lineAt(starts, offset));
			continue;
		}
		let path: string;
		if (!parent) path = "";
		else if (parent.kind === "seq") path = childPath(parent.path, String(parent.count++), true);
		else {
			path = childPath(parent.path, parent.key as string, false);
			parent.key = null;
		}
		if (!lines.has(path)) lines.set(path, lineAt(starts, offset));
		if (e.type === EVENT_ID.SEQUENCE) stack.push({ path, kind: "seq", count: 0, key: null });
		else if (e.type === EVENT_ID.MAPPING) stack.push({ path, kind: "map", count: 0, key: null });
	}
	return lines;
}

function childPath(parent: string, key: string, index: boolean): string {
	if (index) return `${parent}[${key}]`;
	return parent === "" ? key : `${parent}.${key}`;
}

/** Parse YAML text. Throws `MewdrawFormatError` with a line number on a syntax error. */
export function parseYaml(text: string): Parsed {
	let value: unknown;
	let lines: Map<string, number>;
	try {
		value = load(text, { schema: CORE_SCHEMA });
		lines = pathLines(text);
	} catch (error) {
		if (error instanceof YAMLException) {
			const line = error.mark ? error.mark.line + 1 : undefined;
			throw new MewdrawFormatError([
				{ path: "", message: `YAML syntax error: ${error.reason}`, ...(line === undefined ? {} : { line }) },
			]);
		}
		throw error;
	}
	return {
		value,
		lineOf(path) {
			let p = path;
			for (;;) {
				const hit = lines.get(p);
				if (hit !== undefined) return hit;
				if (p === "") return undefined;
				const cut = Math.max(p.lastIndexOf("."), p.lastIndexOf("["));
				p = cut <= 0 ? "" : p.slice(0, cut);
			}
		},
	};
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

/** Strings a YAML 1.1 or 1.2 reader may resolve to something other than a string. */
const AMBIGUOUS =
	/^(?:y|n|yes|no|on|off|true|false|null|~|[-+]?(?:\d[\d_,]*)?\.?\d*(?:e[-+]?\d+)?|0x[\da-f_]+|0o?[0-7_]+|[-+]?\.(?:inf|nan)|\d{4}-\d\d-\d\d.*|\d+:\d\d(?::\d\d)?)$/i;

function quoteAmbiguous(layout: ScalarLayout): void {
	if (layout.isKey || layout.style !== SCALAR_STYLE.PLAIN || layout.node.tag !== "tag:yaml.org,2002:str") return;
	if (AMBIGUOUS.test(layout.node.value.trim()) && layout.node.value !== "") layout.style = SCALAR_STYLE.SINGLE_QUOTED;
}

const BLOCK_ITEM_KEYS = new Set(["elements", "connectors", "slides", "assets", "comments", "rules"]);

const isScalar = (n: Node): boolean => n.kind === "scalar";
const isScalarSeq = (n: Node): boolean => n.kind === "sequence" && n.items.every(isScalar);

function flowSimple(n: Node): boolean {
	if (n.kind === "scalar") return true;
	if (n.kind === "sequence") return n.items.every((i) => isScalar(i) || isScalarSeq(i));
	if (n.kind === "mapping")
		return n.items.every(
			(i) =>
				isScalar(i.value) ||
				isScalarSeq(i.value) ||
				(i.value.kind === "mapping" && i.value.items.every((j) => isScalar(j.value) || isScalarSeq(j.value))),
		);
	return false;
}

function styleNode(node: Node, key: string, parentKey: string, depth: number): void {
	if (node.kind === "sequence") {
		if (flowSimple(node)) node.style = COLLECTION_STYLE.FLOW;
		else for (const item of node.items) styleNode(item, key, parentKey, depth + 1);
	} else if (node.kind === "mapping") {
		const forcedBlock = depth <= 1 || (depth === 2 && (BLOCK_ITEM_KEYS.has(key) || BLOCK_ITEM_KEYS.has(parentKey)));
		if (!forcedBlock && flowSimple(node)) node.style = COLLECTION_STYLE.FLOW;
		else
			for (const item of node.items)
				styleNode(item.value, item.key.kind === "scalar" ? item.key.value : "", key, depth + 1);
	}
}

/** Serialize plain data (objects, arrays, strings, numbers, booleans, null) to the `.mewdraw` YAML style. */
export function dumpYaml(data: unknown): string {
	const docs = jsToAst(data, CORE_SCHEMA);
	for (const doc of docs) if (doc.contents) styleNode(doc.contents, "", "", 0);
	return present(docs, {
		schema: CORE_SCHEMA,
		lineWidth: -1,
		scalarStyleRules: [quoteAmbiguous, ...Object.values(DEFAULT_SCALAR_STYLE_RULES)],
	});
}
