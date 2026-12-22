/**
 * Excalidraw file schema as written by the current upstream release.
 * Sources (excalidraw/excalidraw, master): packages/element/src/types.ts (elements),
 * packages/excalidraw/data/types.ts (ExportedDataState, ExportedLibraryData),
 * packages/excalidraw/types.ts:122 (BinaryFileData), :657 (LibraryItem).
 */

export interface ExcalidrawBoundElement {
	id: string;
	type: "arrow" | "text";
}

export interface ExcalidrawBinding {
	elementId: string;
	/** Ratios of the target's width and height where the arrow aims, 0..1 (may leave the range for "inside" bindings). */
	fixedPoint: [number, number];
	/** `orbit`: stays outside the shape; `inside`: may reach the fixed point; `skip`: no snapping. */
	mode?: "inside" | "orbit" | "skip";
	/** Legacy (<= 0.18) fields, written alongside `mode` so older releases still load the file. */
	focus?: number;
	gap?: number;
	[key: string]: unknown;
}

export interface ExcalidrawElement {
	id: string;
	type: string;
	x: number;
	y: number;
	width: number;
	height: number;
	angle: number;
	strokeColor: string;
	backgroundColor: string;
	fillStyle: string;
	strokeWidth: number;
	strokeStyle: string;
	roughness: number;
	opacity: number;
	groupIds: string[];
	frameId: string | null;
	index: string | null;
	roundness: { type: number; value?: number } | null;
	seed: number;
	version: number;
	versionNonce: number;
	isDeleted: boolean;
	boundElements: ExcalidrawBoundElement[] | null;
	updated: number;
	link: string | null;
	locked: boolean;
	customData?: Record<string, unknown>;
	// Type-specific fields.
	text?: string;
	originalText?: string;
	fontSize?: number;
	fontFamily?: number;
	textAlign?: string;
	verticalAlign?: string;
	containerId?: string | null;
	autoResize?: boolean;
	lineHeight?: number;
	points?: [number, number][];
	pressures?: number[];
	simulatePressure?: boolean;
	startBinding?: ExcalidrawBinding | null;
	endBinding?: ExcalidrawBinding | null;
	startArrowhead?: string | null;
	endArrowhead?: string | null;
	elbowed?: boolean;
	polygon?: boolean;
	fileId?: string | null;
	status?: string;
	scale?: [number, number];
	name?: string | null;
	/** Unknown and forward-compatible fields; preserved through `data.excalidraw`. */
	[key: string]: unknown;
}

export interface ExcalidrawBinaryFile {
	mimeType: string;
	id: string;
	dataURL: string;
	created: number;
	lastRetrieved?: number;
}

export interface ExcalidrawFile {
	type: "excalidraw";
	version: 2;
	source: string;
	elements: ExcalidrawElement[];
	appState: Record<string, unknown>;
	files: Record<string, ExcalidrawBinaryFile>;
}

export interface ExcalidrawClipboard {
	type: "excalidraw/clipboard";
	elements: ExcalidrawElement[];
	files?: Record<string, ExcalidrawBinaryFile>;
}

export interface ExcalidrawLibraryItem {
	id: string;
	status: "published" | "unpublished";
	elements: ExcalidrawElement[];
	created: number;
	name?: string;
}

export interface ExcalidrawLibraryFile {
	type: "excalidrawlib";
	version: 2;
	source: string;
	libraryItems: ExcalidrawLibraryItem[];
}

export const EXCALIDRAW_SOURCE = "https://mewdraw.local";
