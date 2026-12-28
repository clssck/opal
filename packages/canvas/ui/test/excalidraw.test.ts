import { expect, test } from "bun:test";
import { excalidrawFromMarkdown } from "@opal/canvas-formats";
import { convertExcalidraw } from "../src/excalidraw";
import { parseCanvas } from "../src/file";

// Compressed by the reference lz-string implementation, wrapped as the Obsidian plugin saves it.
const note = await Bun.file(new URL("../../formats/test/fixtures/excalidraw-note.md", import.meta.url)).text();
const drawing = { type: "excalidraw", version: 2, elements: [], appState: {}, files: {} };

test("a compressed drawing note becomes an editable canvas", () => {
	const { source, missingImages } = convertExcalidraw(note, true);
	const { elements } = parseCanvas(source);
	expect(elements).toHaveLength(2);
	expect(elements[0]).toMatchObject({ id: "box", type: "shape", shape: "rectangle", label: { text: "Ildikó 🙏" } });
	expect(elements[1]).toMatchObject({ id: "arrow", type: "connector", start: { elementId: "box" } });
	expect(missingImages).toBe(1);
});

test("uncompressed, CRLF and linted notes and .excalidraw files convert to the same canvas", () => {
	const json = excalidrawFromMarkdown(note);
	const expected = convertExcalidraw(note, true);
	expect(convertExcalidraw(json, false)).toEqual(expected);
	expect(convertExcalidraw(`# Text Elements\n# Drawing\n\`\`\`json\n${json}\n\`\`\`\n%%`, true)).toEqual(expected);
	expect(convertExcalidraw(note.replaceAll("\n", "\r\n"), true)).toEqual(expected);
	expect(convertExcalidraw(note.replace("## Drawing\n", "## Drawing\n\n"), true)).toEqual(expected);
	expect(parseCanvas(convertExcalidraw(JSON.stringify(drawing), false).source).elements).toEqual([]);
});

test("damaged, missing and unsupported drawings are rejected", () => {
	const fence = (body: string) => `## Drawing\n\`\`\`compressed-json\n${body}\n\`\`\``;
	const packed = /compressed-json\n([\s\S]*?)\n```/.exec(note)![1]!;
	expect(() => convertExcalidraw(fence(packed.slice(0, 400)), true)).toThrow("damaged");
	expect(() => convertExcalidraw(fence("not*base64"), true)).toThrow("damaged");
	expect(() => convertExcalidraw("```json\n{}\n```", true)).toThrow("no Excalidraw drawing");
	expect(() => convertExcalidraw('{"type":"other","elements":[]}', false)).toThrow("Unsupported");
});
