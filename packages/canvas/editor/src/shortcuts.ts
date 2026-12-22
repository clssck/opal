import type { Editor } from "./editor";
import type { Side } from "./quickconnect";
import type { ToolId } from "./store";

/**
 * Keyboard map, close to Excalidraw's: V/1 select, R/2 rectangle, D/3 diamond, O/4 ellipse,
 * A/5 arrow, L/6 line, P/X/7 pencil, T/8 text, F frame, N sticky note, E/0 eraser, H hand, plus clipboard, history,
 * grouping, ordering and zoom with Cmd/Ctrl.
 */
const TOOL_KEYS: Record<string, ToolId> = {
	v: "select",
	"1": "select",
	r: "rectangle",
	"2": "rectangle",
	d: "diamond",
	"3": "diamond",
	o: "ellipse",
	"4": "ellipse",
	a: "connector",
	"5": "connector",
	l: "line",
	"6": "line",
	p: "freedraw",
	x: "freedraw",
	"7": "freedraw",
	t: "text",
	"8": "text",
	f: "frame",
	e: "eraser",
	"0": "eraser",
	h: "hand",
	b: "table",
	n: "note",
};

const ARROW_SIDES: Record<string, Side> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };

const NUDGE_KEYS: Record<string, [number, number]> = {
	ArrowLeft: [-1, 0],
	ArrowRight: [1, 0],
	ArrowUp: [0, -1],
	ArrowDown: [0, 1],
};

/** Handle a keydown; returns true when it was consumed (caller prevents default). */
export function handleKey(ed: Editor, e: KeyboardEvent): boolean {
	const mod = e.metaKey || e.ctrlKey;
	const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

	if (mod) {
		switch (key) {
			case "z":
				if (e.shiftKey) ed.redo();
				else ed.undo();
				return true;
			case "y":
				ed.redo();
				return true;
			case "a":
				ed.selectAll();
				return true;
			case "d":
				ed.duplicateSelection();
				return true;
			case "g":
				if (e.shiftKey) ed.ungroup();
				else ed.group();
				return true;
			case "]":
				ed.reorder(e.shiftKey ? "front" : "forward");
				return true;
			case "[":
				ed.reorder(e.shiftKey ? "back" : "backward");
				return true;
			case "k":
				// Link for the selection: the host shows the input.
				return ed.requestLink();
			case "l":
				if (e.shiftKey) {
					ed.lockSelection();
					return true;
				}
				return false;
			case "0":
				ed.zoomReset();
				return true;
			case "=":
			case "+":
				ed.zoomBy(1.25);
				return true;
			case "-":
				ed.zoomBy(0.8);
				return true;
			default:
				// Copy, cut and paste arrive as clipboard events, not here.
				return false;
		}
	}

	const side = ARROW_SIDES[key];
	if (e.altKey && side) return ed.selectNeighbour(side);
	if (e.altKey) return false;
	if (key === "Tab") return ed.connectSelection(e.shiftKey ? "down" : "right");

	if (key === "Escape") {
		if (ed.store.state.selection.size > 0 && ed.store.state.tool === "select") ed.select([]);
		ed.tool.cancel();
		ed.setTool("select");
		return true;
	}
	if (key === "Delete" || key === "Backspace") {
		ed.deleteSelection();
		return true;
	}
	if (key === "Enter" || key === "F2") return ed.editSelection();

	const nudge = NUDGE_KEYS[key];
	if (nudge) {
		const grid = ed.store.scene.settings.grid ?? 10;
		const step = e.shiftKey ? grid : 1;
		ed.nudge(nudge[0] * step, nudge[1] * step);
		return true;
	}

	if (key === "!" || (e.shiftKey && e.code === "Digit1")) {
		ed.zoomToFit();
		return true;
	}
	if (key === "@" || (e.shiftKey && e.code === "Digit2")) {
		ed.zoomToSelection();
		return true;
	}
	if (key === "g" && !e.shiftKey) {
		ed.toggleGrid();
		return true;
	}
	if (key === "l" && e.shiftKey) {
		void ed.tidy();
		return true;
	}
	if (key === "q") {
		ed.setTool(ed.store.state.tool, !ed.store.state.toolLock);
		return true;
	}

	const tool = TOOL_KEYS[key];
	if (tool && !e.shiftKey) {
		ed.setTool(tool);
		return true;
	}

	// Typing on a selected shape starts editing its label with that character.
	if (key.length === 1 && !e.shiftKey && ed.store.state.selection.size === 1) {
		return ed.editSelection();
	}
	return false;
}
