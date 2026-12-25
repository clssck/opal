/**
 * Embedding scenes into rendered SVG and PNG files, and reading them back ("universal" export: one file that
 * opens editable in Excalidraw, draw.io and Mewdraw).
 *
 * SVG
 * - Excalidraw: `<metadata>` holding comments `payload-type:application/vnd.excalidraw+json`, `payload-version:2`,
 *   `payload-start`, then base64 of the envelope, then `payload-end` (packages/excalidraw/scene/export.ts:1194-1253).
 * - draw.io: the mxfile XML, attribute-escaped, in the `content` attribute of the root `<svg>` (EditorUi.js:13149,
 *   read back by diagramly/Editor.js:2978-2995).
 * - Mewdraw: an own `<metadata>` block with `mewdraw-payload-*` comments. The prefix keeps Excalidraw's
 *   `<!-- payload-start -->` regex from matching it.
 *
 * PNG (tEXt chunks, placed right after IHDR)
 * - Excalidraw: keyword `application/vnd.excalidraw+json`, text = JSON envelope (data/image.ts:25-47). Excalidraw reads
 *   only the first tEXt chunk, so this chunk is written first.
 * - draw.io: keyword `mxfile`, text = encodeURIComponent(xml) (EditorUi.js:8266; read back by Editor.js:925-1010,
 *   which scans chunks until IDAT, hence "before IDAT").
 * - Mewdraw: keyword `application/vnd.mewdraw+yaml`, same envelope as Excalidraw; the text is a `.mewdraw` file.
 */
import type { Scene } from "@opal/canvas-model";
import { toMewdraw } from "./mewdraw/export";
import { fromMewdraw } from "./mewdraw/import";
import { decodeEnvelope, encodeEnvelope } from "./excalidraw/codec";
import { parseExcalidraw } from "./excalidraw/import";
import type { ExcalidrawFile } from "./excalidraw/types";
import { base64Decode, base64Encode, bytesToBinary, binaryToBytes } from "./util/bytes";
import { type PngChunk, insertTextChunks, makeTextChunk, readPngTexts } from "./util/png";
import { decodeEntities, escapeAttr } from "./util/xml";

export interface Payloads {
	mewdraw?: Scene;
	excalidraw?: ExcalidrawFile;
	/** draw.io file text (`<mxfile>...`, compressed or not). */
	drawio?: string;
}

export const EXCALIDRAW_MIME = "application/vnd.excalidraw+json";
export const MEWDRAW_MIME = "application/vnd.mewdraw+yaml";
const MEWDRAW_PAYLOAD_VERSION = "1";

/** The `.mewdraw` text embedded for lossless reopening: every digit kept, derived sections left out. */
function embeddedMewdraw(scene: Scene): string {
	return toMewdraw(scene, { precision: "exact", derived: false });
}

/** Base64 of the Latin-1 envelope string, as Excalidraw's `stringToBase64(json, true)` produces. */
function envelopeBase64(json: string): string {
	return base64Encode(binaryToBytes(encodeEnvelope(json)));
}

// ---------------------------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------------------------

const ROOT_TAG = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/;
const EXCALIDRAW_BLOCK =
	/<!--\s*svg-source:excalidraw\s*-->\s*<metadata>[\s\S]*?payload-end -->\s*<\/metadata>|<metadata>\s*<!--\s*payload-type:application\/vnd\.excalidraw\+json[\s\S]*?payload-end -->\s*<\/metadata>/;
const MEWDRAW_BLOCK = /<metadata[^>]*>\s*<!--\s*mewdraw-payload-type:[\s\S]*?mewdraw-payload-end -->\s*<\/metadata>/;

function stripEmbedded(svg: string): string {
	let out = svg.replace(EXCALIDRAW_BLOCK, "").replace(MEWDRAW_BLOCK, "");
	const root = ROOT_TAG.exec(out);
	if (root) {
		const cleaned = root[0].replace(/\scontent\s*=\s*(?:"[^"]*"|'[^']*')/, "");
		out = out.slice(0, root.index) + cleaned + out.slice(root.index + root[0].length);
	}
	return out;
}

/** Add payloads to an SVG string. Existing embedded payloads are replaced. Throws if the input has no root `<svg>`. */
export function embedInSvg(svg: string, payloads: Payloads): string {
	const clean = stripEmbedded(svg);
	const root = ROOT_TAG.exec(clean);
	if (!root) throw new Error("Not an SVG document");
	let tag = root[0];
	let inner = "";
	if (payloads.excalidraw) {
		inner +=
			`<!-- svg-source:excalidraw --><metadata><!-- payload-type:${EXCALIDRAW_MIME} --><!-- payload-version:2 --><!-- payload-start -->` +
			`${envelopeBase64(JSON.stringify(payloads.excalidraw))}<!-- payload-end --></metadata>`;
	}
	if (payloads.mewdraw) {
		inner +=
			`<metadata><!-- mewdraw-payload-type:${MEWDRAW_MIME} --><!-- mewdraw-payload-version:${MEWDRAW_PAYLOAD_VERSION} --><!-- mewdraw-payload-start -->` +
			`${envelopeBase64(embeddedMewdraw(payloads.mewdraw))}<!-- mewdraw-payload-end --></metadata>`;
	}
	if (payloads.drawio) tag = `${tag.slice(0, -1)} content="${escapeAttr(payloads.drawio)}">`;
	if (tag.endsWith("/>")) throw new Error("Cannot embed into a self-closing <svg/>");
	return clean.slice(0, root.index) + tag + inner + clean.slice(root.index + root[0].length);
}

function svgRootContent(svg: string): string | undefined {
	const root = ROOT_TAG.exec(svg);
	if (!root) return undefined;
	const m = /\scontent\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(root[0]);
	if (!m) return undefined;
	let content = decodeEntities(m[1] ?? m[2] ?? "");
	// draw.io also wrote base64 and percent-encoded content in older versions (diagramly/Editor.js:2982-2990).
	if (content.charAt(0) !== "<" && content.charAt(0) !== "%")
		content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(base64Decode(content));
	if (content.charAt(0) === "%") content = decodeURIComponent(content);
	return content;
}

/** True when the SVG root carries a draw.io diagram in its `content` attribute. */
export function svgHasDrawio(svg: string): boolean {
	const root = ROOT_TAG.exec(svg);
	return !!root && /\scontent\s*=\s*["']\s*(?:<|&lt;)(?:mxfile|mxGraphModel|diagram)/.test(root[0]);
}

/** `plainV1Re` matches the payload-version comment of a format whose version 1 stored plain (not byte-string) base64; null when every version is byte-string. */
function svgPayload(
	svg: string,
	type: string,
	start: string,
	end: string,
	plainV1Re: RegExp | null,
): string | undefined {
	if (!svg.includes(type)) return undefined;
	const m = new RegExp(`<!--\\s*${start}\\s*-->\\s*([\\s\\S]+?)\\s*<!--\\s*${end}\\s*-->`).exec(svg);
	if (!m) throw new Error("SVG payload markers are incomplete");
	// Excalidraw payload version 1 stored a plain base64 of the JSON; Excalidraw still reads it (scene/export.ts:1229-1234).
	const plain = plainV1Re !== null && (plainV1Re.exec(svg)?.[1] ?? "1") === "1";
	const raw = base64Decode(m[1]!);
	return plain ? decodeEnvelope(new TextDecoder().decode(raw)) : decodeEnvelope(bytesToBinary(raw));
}

export function extractFromSvg(svg: string): Payloads {
	const out: Payloads = {};
	const ex = svgPayload(
		svg,
		`payload-type:${EXCALIDRAW_MIME}`,
		"payload-start",
		"payload-end",
		/<!--\s*payload-version:(\d+)\s*-->/,
	);
	if (ex !== undefined) {
		const file = parseExcalidraw(ex);
		out.excalidraw = {
			type: "excalidraw",
			version: 2,
			source: "",
			appState: {},
			files: {},
			...JSON.parse(ex),
			elements: file.elements,
		} as ExcalidrawFile;
	}
	const mw = svgPayload(
		svg,
		`mewdraw-payload-type:${MEWDRAW_MIME}`,
		"mewdraw-payload-start",
		"mewdraw-payload-end",
		null,
	);
	if (mw !== undefined) out.mewdraw = fromMewdraw(mw);
	const dio = svgRootContent(svg);
	if (dio !== undefined && /^\s*<(mxfile|mxGraphModel|diagram)\b/.test(dio)) out.drawio = dio;
	return out;
}

// ---------------------------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------------------------

export function embedInPng(png: Uint8Array, payloads: Payloads): Uint8Array {
	const chunks: PngChunk[] = [];
	if (payloads.excalidraw)
		chunks.push(makeTextChunk(EXCALIDRAW_MIME, encodeEnvelope(JSON.stringify(payloads.excalidraw))));
	if (payloads.drawio) chunks.push(makeTextChunk("mxfile", encodeURIComponent(payloads.drawio)));
	if (payloads.mewdraw) chunks.push(makeTextChunk(MEWDRAW_MIME, encodeEnvelope(embeddedMewdraw(payloads.mewdraw))));
	return chunks.length === 0 ? png : insertTextChunks(png, chunks);
}

export function extractFromPng(png: Uint8Array): Payloads {
	const out: Payloads = {};
	for (const { keyword, text } of readPngTexts(png)) {
		if (keyword === EXCALIDRAW_MIME && !out.excalidraw) {
			const json = decodeEnvelope(text);
			out.excalidraw = {
				type: "excalidraw",
				version: 2,
				source: "",
				appState: {},
				files: {},
				...JSON.parse(json),
				elements: parseExcalidraw(json).elements,
			} as ExcalidrawFile;
		} else if (keyword === MEWDRAW_MIME && !out.mewdraw) {
			out.mewdraw = fromMewdraw(decodeEnvelope(text));
		} else if ((keyword === "mxfile" || keyword === "mxGraphModel") && !out.drawio) {
			// Java's URLEncoder wrote "+" for spaces (Editor.js:965); a literal "+" never occurs in encodeURIComponent output.
			let xml = text.replace(/\+/g, " ");
			if (xml.charAt(0) === "%") xml = decodeURIComponent(xml);
			if (xml.charAt(0) === "%") xml = decodeURIComponent(xml);
			out.drawio = xml;
		}
	}
	return out;
}
