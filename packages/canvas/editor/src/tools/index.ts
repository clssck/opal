import type { ShapeKind } from "@opal/canvas-model";
import type { Editor } from "../editor";
import type { ToolId } from "../store";
import type { Tool } from "../tool";
import { BoxTool, TableTool } from "./box";
import { ConnectorTool } from "./connector";
import { FreedrawTool } from "./freedraw";
import { SelectTool } from "./select";
import { EraserTool, HandTool, TextTool } from "./simple";

const SHAPES: readonly ShapeKind[] = [
	"rectangle",
	"ellipse",
	"diamond",
	"triangle",
	"parallelogram",
	"hexagon",
	"cylinder",
	"document",
	"cloud",
	"note",
];

export function createTool(id: ToolId, ed: Editor): Tool {
	switch (id) {
		case "select":
			return new SelectTool(ed);
		case "hand":
			return new HandTool();
		case "eraser":
			return new EraserTool(ed);
		case "text":
			return new TextTool(ed);
		case "frame":
			return new BoxTool(ed, { type: "frame" });
		case "freedraw":
			return new FreedrawTool(ed);
		case "connector":
			return new ConnectorTool(ed, false);
		case "line":
			return new ConnectorTool(ed, true);
		case "table":
			return new TableTool(ed);
		default: {
			const shape = SHAPES.find((s) => s === id);
			if (!shape) throw new Error(`Unknown tool: ${id}`);
			return new BoxTool(ed, { type: "shape", shape });
		}
	}
}
