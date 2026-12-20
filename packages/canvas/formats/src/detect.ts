/** Format sniffing for files and clipboard text. Never throws; unrecognised input is `unknown`. */
import { isObject } from "./common/scene";
import { EXCALIDRAW_MIME, MEWDRAW_MIME, svgHasDrawio } from "./embed";
import { type PngText, isPng, readPngTexts } from "./util/png";

export type FormatName =
	| "mewdraw"
	| "mewdraw-svg"
	| "mewdraw-png"
	| "excalidraw"
	| "excalidraw-clipboard"
	| "excalidrawlib"
	| "drawio"
	| "drawio-svg"
	| "drawio-png"
	| "excalidraw-svg"
	| "excalidraw-png"
	| "mermaid"
	| "svg"
	| "png"
	| "unknown";

/** Mermaid diagram type keywords (first statement of a diagram). */
const MERMAID_START =
	/^(?:graph|flowchart(?:-elk)?|erDiagram|sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|journey|gantt|pie|gitGraph|mindmap|timeline|quadrantChart|requirementDiagram|C4(?:Context|Container|Component|Dynamic|Deployment)|block-beta|xychart-beta|sankey-beta|architecture-beta|packet-beta|kanban)\b/;

function firstMermaidLine(text: string): string | undefined {
	let body = text;
	if (/^\s*---\s*\n/.test(body)) body = body.replace(/^\s*---\s*\n[\s\S]*?\n---\s*(?:\n|$)/, "");
	for (const raw of body.split(/\r?\n/)) {
		const line = raw.trim();
		if (line === "" || line.startsWith("%%")) continue;
		return line;
	}
	return undefined;
}

/** The `mewdraw: 1` header line of a `.mewdraw` file (comments may come before it). `mewdraw: model/v1` specs do not match. */
const MEWDRAW_HEADER = /^mewdraw[ \t]*:[ \t]*["']?\d/m;

function detectJson(text: string): FormatName {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return "unknown";
	}
	if (Array.isArray(data))
		return data.length > 0 && data.every((e) => isObject(e) && typeof e.type === "string" && "id" in e)
			? "excalidraw-clipboard"
			: "unknown";
	if (!isObject(data)) return "unknown";
	if (data.type === "excalidraw" && Array.isArray(data.elements)) return "excalidraw";
	if (
		(data.type === "excalidraw/clipboard" || data.type === "excalidraw-api/clipboard") &&
		Array.isArray(data.elements)
	)
		return "excalidraw-clipboard";
	if (data.type === "excalidrawlib") return "excalidrawlib";
	return "unknown";
}

function detectXml(text: string): FormatName {
	const head = text.replace(/^\uFEFF/, "").replace(/^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*/i, "");
	if (/^<(?:mxfile|mxGraphModel|diagram)\b/.test(head)) return "drawio";
	if (!/^<svg\b/i.test(head)) return "unknown";
	if (text.includes(`mewdraw-payload-type:${MEWDRAW_MIME}`)) return "mewdraw-svg";
	if (text.includes(`payload-type:${EXCALIDRAW_MIME}`)) return "excalidraw-svg";
	if (svgHasDrawio(head)) return "drawio-svg";
	return "svg";
}

function detectPng(bytes: Uint8Array): FormatName {
	let texts: PngText[];
	try {
		texts = readPngTexts(bytes);
	} catch {
		return "png";
	}
	const has = (keyword: string) => texts.some((t) => t.keyword === keyword);
	if (has(MEWDRAW_MIME)) return "mewdraw-png";
	if (has(EXCALIDRAW_MIME)) return "excalidraw-png";
	if (has("mxfile") || has("mxGraphModel")) return "drawio-png";
	return "png";
}

export function detectFormat(input: string | Uint8Array): FormatName {
	if (typeof input !== "string") {
		if (isPng(input)) return detectPng(input);
		return detectFormat(new TextDecoder("utf-8").decode(input));
	}
	const text = input.replace(/^\uFEFF/, "").trim();
	if (text === "") return "unknown";
	if (text[0] === "{" || text[0] === "[") return detectJson(text);
	if (text[0] === "<") return detectXml(text);
	if (MEWDRAW_HEADER.test(text.slice(0, 4000))) return "mewdraw";
	const line = firstMermaidLine(text);
	return line !== undefined && MERMAID_START.test(line) ? "mermaid" : "unknown";
}
