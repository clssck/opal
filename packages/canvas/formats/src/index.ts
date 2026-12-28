/**
 * @opal/canvas-formats: the native `.mewdraw` file (YAML), converters between the Mewdraw scene model and Excalidraw, draw.io
 * and Mermaid, plus the SVG/PNG embedding that makes exported pictures re-openable. Mermaid import (which needs dagre) is a
 * separate entry, `@opal/canvas-formats/mermaid-import`; `importAny` loads it on demand.
 */
export { detectFormat, type FormatName } from "./detect";
export { importAny } from "./import-any";

export {
	toMewdraw,
	fromMewdraw,
	parseMewdraw,
	directionOf,
	MewdrawFormatError,
	formatProblem,
	MEWDRAW_FORMAT_VERSION,
} from "./mewdraw";
export type { ToMewdrawOptions, ParsedMewdraw, BoardComment, Direction, Problem } from "./mewdraw";

export { toExcalidraw, toExcalidrawClipboard, type ToExcalidrawOptions } from "./excalidraw/export";
export { fromExcalidraw, parseExcalidraw, importExcalidrawData, type ExcalidrawData } from "./excalidraw/import";
export { fromExcalidrawLibrary, toExcalidrawLibrary, type ImportedLibrary } from "./excalidraw/library";
export { excalidrawFromMarkdown } from "./excalidraw/markdown";
export { encodeEnvelope, decodeEnvelope } from "./excalidraw/codec";
export type {
	ExcalidrawElement,
	ExcalidrawFile,
	ExcalidrawClipboard,
	ExcalidrawBinaryFile,
	ExcalidrawLibraryFile,
	ExcalidrawLibraryItem,
} from "./excalidraw/types";

export { toDrawio, type ToDrawioOptions } from "./drawio/export";
export { fromDrawio, drawioPageCount, type FromDrawioOptions } from "./drawio/import";
export { compressDiagram, decompressDiagram } from "./drawio/cells";

export { toMermaid } from "./mermaid/export";

export {
	embedInSvg,
	embedInPng,
	extractFromSvg,
	extractFromPng,
	svgHasDrawio,
	EXCALIDRAW_MIME,
	MEWDRAW_MIME,
	type Payloads,
} from "./embed";

export { writePdf, type PdfPage, type PdfOptions } from "./pdf/pdf";
export { writePptx, type PptxSlide, type PptxOptions } from "./pptx/pptx";
export { zipStore, unzipStore, type ZipEntry } from "./util/zip";
export { inlineAssets, type AssetFetch } from "./util/inline";
