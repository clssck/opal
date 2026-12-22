import type { Element, ShapeElement, Style } from "@opal/canvas-model";

/** The sticky-note palette: paper fill and a slightly darker edge. Notes use only these, not the general swatches. */
export const NOTE_COLORS = [
	{ fill: "#fff3a3", stroke: "#e2c93f", name: "Yellow" },
	{ fill: "#ffc9de", stroke: "#e58bb0", name: "Pink" },
	{ fill: "#c6f0c2", stroke: "#7fc47a", name: "Green" },
	{ fill: "#bfe3ff", stroke: "#72b3e6", name: "Blue" },
	{ fill: "#dccbff", stroke: "#a98ae6", name: "Purple" },
	{ fill: "#ffd9a8", stroke: "#e5a85c", name: "Orange" },
] as const;

/** Side of a note placed with a click. */
export const NOTE_SIZE = 160;
/** Largest text size on a note; longer text shrinks to fit (see `fitFontSize`). */
export const NOTE_FONT_SIZE = 24;

/** Style of a sticky note of the given paper colour, on top of the user's current defaults (font family). */
export function noteStyle(base: Style, fill: string): Style {
	const paper = NOTE_COLORS.find((c) => c.fill === fill) ?? NOTE_COLORS[0];
	return {
		...base,
		fill: paper.fill,
		fillStyle: "solid",
		stroke: paper.stroke,
		strokeWidth: 1,
		strokeStyle: "solid",
		roughness: 0,
		radius: 0,
		opacity: 1,
		textColor: "#1e1e1e",
		textAlign: "center",
		verticalAlign: "middle",
		fontSize: NOTE_FONT_SIZE,
	};
}

export const isNote = (el: Element): el is ShapeElement => el.type === "shape" && el.shape === "note";
