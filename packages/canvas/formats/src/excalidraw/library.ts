/**
 * `.excalidrawlib` libraries.
 * v2 (current): `{type:"excalidrawlib", version:2, source, libraryItems:[{id, status, elements, created, name?}]}`
 * v1 (legacy, still importable): `{type:"excalidrawlib", version:1, library:[[element, ...], ...]}`
 * Sources: packages/excalidraw/data/types.ts:52, data/json.ts:128 (`isValidLibrary`), types.ts:652-667.
 */
import { type Scene, createScene } from "@opal/canvas-model";
import { isObject } from "../common/scene";
import { hashHex } from "../util/bytes";
import { toExcalidraw } from "./export";
import { importExcalidrawData } from "./import";
import { type ExcalidrawElement, type ExcalidrawLibraryFile, EXCALIDRAW_SOURCE } from "./types";

export interface ImportedLibrary {
	/** Library name when the file carries one (not part of the upstream schema; some publishers add it). */
	name?: string;
	items: Scene[];
	/** Per-item names, parallel to `items`. */
	itemNames: (string | undefined)[];
}

function elementsOf(item: unknown): { elements: ExcalidrawElement[]; name?: string } {
	if (Array.isArray(item)) return { elements: item.filter(isObject) as ExcalidrawElement[] };
	if (isObject(item) && Array.isArray(item.elements)) {
		return {
			elements: item.elements.filter(isObject) as ExcalidrawElement[],
			...(typeof item.name === "string" ? { name: item.name } : {}),
		};
	}
	return { elements: [] };
}

export function fromExcalidrawLibrary(input: string | object): ImportedLibrary {
	const data: unknown = typeof input === "string" ? JSON.parse(input.replace(/^\uFEFF/, "")) : input;
	if (!isObject(data) || data.type !== "excalidrawlib") throw new Error("Not an Excalidraw library");
	const raw = Array.isArray(data.libraryItems) ? data.libraryItems : Array.isArray(data.library) ? data.library : null;
	if (!raw) throw new Error("Excalidraw library has no items");
	const items: Scene[] = [];
	const itemNames: (string | undefined)[] = [];
	for (const entry of raw) {
		const { elements, name } = elementsOf(entry);
		if (elements.length === 0) continue;
		items.push(importExcalidrawData({ elements, files: {}, appState: {} }));
		itemNames.push(name);
	}
	return { ...(typeof data.name === "string" ? { name: data.name } : {}), items, itemNames };
}

/** Build a v2 library from scenes. Image elements are dropped (Excalidraw disallows them in libraries, constants.ts:548). */
export function toExcalidrawLibrary(
	items: readonly Scene[],
	names: readonly (string | undefined)[] = [],
): ExcalidrawLibraryFile {
	return {
		type: "excalidrawlib",
		version: 2,
		source: EXCALIDRAW_SOURCE,
		libraryItems: items.map((scene, i) => {
			const elements = toExcalidraw({ ...createScene(), ...scene }, { exact: true }).elements.filter(
				(e) => e.type !== "image",
			);
			const name = names[i];
			return {
				id: hashHex(JSON.stringify(scene.elements.map((e) => e.id))),
				status: "unpublished" as const,
				elements,
				created: 1,
				...(name ? { name } : {}),
			};
		}),
	};
}
