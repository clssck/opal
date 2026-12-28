import { excalidrawFromMarkdown, importExcalidrawData, parseExcalidraw } from "@opal/canvas-formats";
import { serializeCanvas } from "./file";

export interface ConvertedDrawing {
	/** Opal canvas file contents. */
	source: string;
	/** Images the drawing refers to but does not contain. */
	missingImages: number;
}

/** Convert an Excalidraw file, or a note saved by the Obsidian Excalidraw plugin, to an Opal canvas. */
export function convertExcalidraw(source: string, markdown: boolean): ConvertedDrawing {
	const drawing = parseExcalidraw(markdown ? excalidrawFromMarkdown(source) : source);
	const scene = importExcalidrawData(drawing);
	const images = drawing.elements.filter((element) => element.type === "image" && !element.isDeleted).length;
	return {
		source: serializeCanvas(scene),
		missingImages: images - scene.elements.filter((element) => element.type === "image").length,
	};
}
