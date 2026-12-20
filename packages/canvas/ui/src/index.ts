import { Editor, importImageFile, type ToolId } from "@opal/canvas-editor";
import type { Vec2 } from "@opal/canvas-model";
import {
	ArrowUpRight,
	Boxes,
	Circle,
	Cloud,
	Copy,
	Database,
	Diamond,
	Download,
	FileText,
	Frame,
	Grid2x2,
	Group,
	Hand,
	Hexagon,
	Link,
	Maximize2,
	Minus,
	MousePointer2,
	Palette,
	Pencil,
	Plus,
	Redo2,
	Shapes,
	Square,
	StickyNote,
	Table,
	Trash,
	Triangle,
	Type,
	Undo2,
	Ungroup,
	Waypoints,
	Workflow,
	GitFork,
	X,
	createElement,
	type IconNode,
} from "lucide";
import { showEmbed } from "./embeds";
import { exportCanvas } from "./export";
import { isNotePath, parseCanvas, serializeCanvas, validateClipboard, validateInlineAsset } from "./file";
import { MAX_FLOW_SOURCE, showFlow } from "./flow";
import { showIcons } from "./icons";
import { showStyle } from "./style";
import type { CanvasHost, CanvasView } from "./types";

export type { CanvasHost, CanvasView } from "./types";

const shapes: readonly [ToolId, string, IconNode][] = [
	["rectangle", "Rectangle", Square],
	["diamond", "Decision", Diamond],
	["ellipse", "Ellipse", Circle],
	["cylinder", "Database", Database],
	["cloud", "Cloud", Cloud],
	["hexagon", "Hexagon", Hexagon],
	["document", "Document", FileText],
	["triangle", "Triangle", Triangle],
	["table", "Table", Table],
	["frame", "Frame", Frame],
	["note", "Sticky note", StickyNote],
	["line", "Line", Minus],
];

type Panel = "Shapes" | "Icons" | "Mermaid" | "Mermaid flowchart" | "Note" | "Link" | "Style" | "Export";

/** Each pane owns its editor, undo stack, focus, transient panels and export jobs. */
export function mountCanvas(container: HTMLElement, host: CanvasHost): CanvasView {
	let source = host.source;
	let committed = parseCanvas(source);
	const doc = container.ownerDocument;
	const root = doc.createElement("div");
	root.className = "opal-canvas";
	container.append(root);
	function block(parent: HTMLElement, name: string) {
		const el = doc.createElement("div");
		el.className = `oc-${name}`;
		parent.append(el);
		return el;
	}
	const toolbar = block(root, "toolbar");
	const tools = block(toolbar, "tools");
	const stage = block(root, "stage");
	stage.setAttribute("role", "application");
	stage.ariaLabel = "Canvas. R for rectangle, A for connector, hold Space to pan. Escape deselects.";
	const footer = block(root, "footer");
	const actions = block(root, "actions");
	const hint = block(root, "hint");
	const panel = block(root, "panel");
	panel.hidden = true;
	const panelHeader = block(panel, "panel-header");
	const title = doc.createElement("strong");
	panelHeader.append(title);
	const body = block(panel, "panel-body");
	const notice = block(root, "notice");
	notice.setAttribute("role", "status");
	let timeout: number | undefined;
	function inform(message: string, error = false) {
		window.clearTimeout(timeout);
		notice.textContent = message;
		notice.classList.toggle("oc-error", error);
		if (!error)
			timeout = window.setTimeout(() => {
				notice.textContent = "";
			}, 3500);
	}
	function report(error: unknown) {
		inform(error instanceof Error ? error.message : String(error), true);
	}

	// A vault has no remote asset service. Check native clipboard drawings before the
	// engine can load their images; references outside the copied selection are dropped.
	stage.addEventListener(
		"paste",
		(event) => {
			if (editor.readOnly || event.target instanceof HTMLTextAreaElement || event.clipboardData?.files.length) return;
			const text = event.clipboardData?.getData("text/plain");
			if (!text) return;
			try {
				if (validateClipboard(text) || !pasteSource(text)) return;
			} catch (error) {
				report(error);
			}
			event.stopImmediatePropagation();
			event.preventDefault();
		},
		true,
	);
	// Pasting from a Markdown note or a diagram editor opens the source for review.
	// Only explicit Mermaid headers count; ordinary prose stays a text element.
	function pasteSource(text: string, file = false) {
		const trimmed = text.trim();
		const fence = /^```(?:opal-)?mermaid[ \t]*\r?\n([\s\S]*)\n```$/i.exec(trimmed);
		const value = fence?.[1] ?? trimmed;
		const header = value.replace(/^(?:[ \t]*(?:%%[^\n]*)?\r?\n)*/, "");
		const graph = /^(?:flowchart|graph)[ \t]+(?:LR|RL|TD|TB|BT)\b/i.test(header.trimStart());
		if (
			!graph &&
			!file &&
			!fence &&
			!/^(?:erDiagram|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|mindmap|gantt|gitGraph)\b/.test(
				header.trimStart(),
			)
		) {
			if (text.length <= 64_000) return false;
			inform("Text is too long. Paste up to 64,000 characters at a time.", true);
		} else if (value.length > (graph ? MAX_FLOW_SOURCE : 256_000)) {
			inform("Mermaid source is too large. Split it into smaller diagrams.", true);
		} else {
			show(graph ? "Mermaid flowchart" : "Mermaid", value);
		}
		return true;
	}
	let revision = 0;
	const onFiles = async (files: File[], at: Vec2) => {
		const started = revision;
		for (const file of files) {
			try {
				if (/\.(mmd|mermaid)$/i.test(file.name)) {
					if (files.length > 1) throw new Error("Open one Mermaid file at a time.");
					if (file.size > MAX_FLOW_SOURCE * 4) throw new Error("Mermaid file is too large.");
					const text = await file.text();
					if (revision === started) pasteSource(text, true);
					return;
				}
				if (!file.type.startsWith("image/")) throw new Error("Drop an image or a Mermaid (.mmd) file.");
				if (file.size > 32 * 1024 * 1024) throw new Error("Image is too large.");
				const { asset, w, h } = await importImageFile(file);
				if (revision !== started) return;
				validateInlineAsset(asset);
				editor.insertImage(asset, { at, w, h });
			} catch (error) {
				if (revision !== started) return;
				report(error);
			}
		}
	};
	const editor = new Editor(stage, {
		scene: committed,
		localInput: true,
		renderer: { worker: false },
		onFiles: (files, at) => void onFiles(files, at),
	});
	const theme = () =>
		editor.setTheme(
			doc.body.classList.contains("theme-dark") || getComputedStyle(root).colorScheme === "dark" ? "dim" : "light",
		);
	const themeChanges = new MutationObserver(theme);
	themeChanges.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-flavor", "class"] });
	themeChanges.observe(doc.body, { attributes: true, attributeFilter: ["class"] });
	theme();
	let destroyed = false;
	let activePanel: Panel | undefined;
	let disposePanel: (() => void) | undefined;
	const panelButtons = new Map<Panel, HTMLButtonElement>();
	const toolButtons = new Map<ToolId, HTMLButtonElement>();
	function button(parent: HTMLElement, label: string, icon: IconNode | null, click: () => void, text = false) {
		const control = doc.createElement("button");
		control.type = "button";
		control.className = "oc-button";
		control.title = label;
		control.ariaLabel = label;
		if (icon) control.append(createElement(icon, { width: 17, height: 17, "aria-hidden": "true" }));
		if (!icon || text) control.append(label);
		control.addEventListener("click", () => {
			click();
			if (panel.hidden && doc.activeElement === control) stage.focus({ preventScroll: true });
		});
		parent.append(control);
		return control;
	}
	function closePanel() {
		if (activePanel) panelButtons.get(activePanel)?.setAttribute("aria-expanded", "false");
		activePanel = undefined;
		disposePanel?.();
		disposePanel = undefined;
		panel.hidden = true;
		body.replaceChildren();
	}
	function resume() {
		closePanel();
		stage.focus({ preventScroll: true });
	}
	button(panelHeader, "Close panel", X, resume);
	const pick = (tool: ToolId) => {
		editor.setTool(tool);
		resume();
	};
	async function download(format: "svg" | "png" | "pdf" | "opalcanvas") {
		resume();
		exportButton.disabled = true;
		try {
			const blob =
				format === "opalcanvas"
					? new Blob([serializeCanvas(editor.getScene())], { type: "application/json" })
					: await exportCanvas(editor.getScene(), format);
			const name = (host.path.split("/").pop() || "Canvas").replace(/\.opalcanvas$/i, "");
			if (destroyed) return;
			await host.saveExport(`${name}.${format}`, blob);
			inform(format === "opalcanvas" ? "Canvas copy saved." : `${format.toUpperCase()} exported.`);
		} catch (error) {
			report(error);
		} finally {
			exportButton.disabled = false;
		}
	}
	function show(kind: Panel, initialSource?: string) {
		if (kind === activePanel && initialSource === undefined) return resume();
		closePanel();
		activePanel = kind;
		panelButtons.get(kind)?.setAttribute("aria-expanded", "true");
		panel.hidden = false;
		title.textContent = kind === "Icons" ? "Architecture icons" : kind;
		body.scrollTop = 0;
		switch (kind) {
			case "Shapes": {
				const grid = block(body, "shape-list");
				for (const [tool, label, icon] of shapes) button(grid, label, icon, () => pick(tool), true);
				break;
			}
			case "Style":
				showStyle(body, editor);
				break;
			case "Icons":
				disposePanel = showIcons(body, editor, resume);
				break;
			case "Mermaid flowchart":
				disposePanel = showFlow(body, editor, host, resume, initialSource);
				break;
			case "Export":
				button(body, "Save a copy (.opalcanvas)", Copy, () => void download("opalcanvas"), true);
				for (const format of ["svg", "png", "pdf"] as const)
					button(body, `Export ${format.toUpperCase()}`, Download, () => void download(format), true);
				break;
			default:
				disposePanel = showEmbed(
					body,
					editor,
					host,
					kind === "Note" ? "note" : kind === "Mermaid" ? "mermaid" : "link",
					resume,
					initialSource,
				);
		}
		if (!body.contains(doc.activeElement))
			(
				body.querySelector<HTMLElement>("input, textarea, select, button") ?? panelHeader.querySelector("button")
			)?.focus({ preventScroll: true });
	}
	function panelButton(parent: HTMLElement, kind: Panel, label: string, icon: IconNode) {
		const control = button(parent, label, icon, () => show(kind));
		if (parent !== actions) {
			const caption = doc.createElement("span");
			caption.textContent = kind === "Mermaid flowchart" ? "Flowchart" : kind;
			control.append(caption);
		}
		control.setAttribute("aria-expanded", "false");
		panelButtons.set(kind, control);
		return control;
	}
	function toolButton(tool: ToolId, label: string, icon: IconNode) {
		toolButtons.set(
			tool,
			button(tools, label, icon, () => pick(tool)),
		);
	}
	toolButton("select", "Select (V)", MousePointer2);
	toolButton("hand", "Pan (H)", Hand);
	const shapesButton = panelButton(tools, "Shapes", "Shapes", Shapes);
	toolButton("connector", "Connector (A)", ArrowUpRight);
	toolButton("text", "Text (T)", Type);
	toolButton("freedraw", "Draw (P)", Pencil);
	panelButton(tools, "Icons", "Icons", Boxes);
	panelButton(tools, "Mermaid flowchart", "Mermaid flowchart", GitFork);
	panelButton(tools, "Mermaid", "Mermaid diagram (Pele)", Workflow);
	panelButton(tools, "Note", "Embed note", FileText);
	panelButton(tools, "Style", "Style", Palette);
	async function arrange() {
		resume();
		try {
			if (await editor.tidy({ animate: false })) editor.zoomToFit();
			else inform("Connect shapes first, or select a different flow to arrange.");
		} catch (error) {
			report(error);
		}
	}
	const layout = button(tools, "Auto layout", Waypoints, () => void arrange());
	const exportButton = panelButton(toolbar, "Export", "Export", Download);
	const undo = button(footer, "Undo", Undo2, () => editor.undo());
	const redo = button(footer, "Redo", Redo2, () => editor.redo());
	const grid = button(footer, "Snap to grid (G)", Grid2x2, () => editor.toggleGrid());
	const status = block(footer, "status");
	button(footer, "Zoom out", Minus, () => editor.zoomBy(0.8));
	const zoom = button(footer, "Reset zoom", null, () => editor.zoomReset());
	button(footer, "Zoom in", Plus, () => editor.zoomBy(1.25));
	button(footer, "Fit to view", Maximize2, () => editor.zoomToFit());
	const edit = button(
		actions,
		"Edit",
		Pencil,
		() => {
			const data = editor.selected()[0]?.data;
			if (data?.opalMermaid) show("Mermaid");
			else if (data?.opalNote) show("Note");
			else editor.editSelection();
		},
		true,
	);
	const open = button(
		actions,
		"Open note",
		FileText,
		() => {
			const data = editor.selected()[0]?.data;
			const path = data?.opalLink ?? data?.opalNote;
			if (isNotePath(path)) host.openNote(path);
		},
		true,
	);
	panelButton(actions, "Link", "Link to note", Link);
	const group = button(actions, "Group", Group, () => editor.group());
	const ungroup = button(actions, "Ungroup", Ungroup, () => editor.ungroup());
	button(actions, "Duplicate", Copy, () => editor.duplicateSelection());
	button(actions, "Delete", Trash, () => editor.deleteSelection());

	function update() {
		const { tool, selection, scene } = editor.store.state;
		const count = scene.elements.length;
		const first = selection.size === 1 ? editor.store.get(selection.values().next().value!) : undefined;
		const readonly = editor.readOnly;
		for (const [id, control] of toolButtons) control.ariaPressed = String(tool === id);
		shapesButton.ariaPressed = String(shapes.some(([id]) => id === tool));
		grid.ariaPressed = String(scene.settings.grid !== null);
		grid.disabled = readonly;
		undo.disabled = readonly || !editor.history.canUndo;
		redo.disabled = readonly || !editor.history.canRedo;
		layout.disabled = readonly || count < 2;
		actions.hidden = readonly || selection.size === 0 || editor.isEditing;
		edit.hidden = !first || first.type === "freedraw";
		open.hidden = !(first?.data?.opalLink || first?.data?.opalNote);
		group.hidden = selection.size < 2;
		ungroup.hidden = !Array.from(selection).some((id) => editor.store.get(id)?.groupIds.length);
		hint.hidden = readonly || count > 0 || tool !== "select" || editor.isEditing;
		status.textContent = readonly
			? "Read only"
			: tool !== "select"
				? tool
				: selection.size
					? `${selection.size} selected`
					: `${count} ${count === 1 ? "object" : "objects"}`;
		zoom.textContent = `${Math.round(editor.zoom * 100)}%`;
	}
	hint.textContent = "Choose Shapes, press R to draw, or paste a Mermaid diagram.";
	function save() {
		const scene = editor.getScene();
		if (scene === committed) return;
		try {
			const next = serializeCanvas(scene);
			const previous = source;
			source = next;
			try {
				if (next !== previous) host.onChange(next);
			} catch (error) {
				source = previous;
				throw error;
			}
			committed = scene;
			if (notice.classList.contains("oc-error")) inform("");
		} catch (error) {
			report(error);
		}
	}
	editor.on("change", (kinds) => {
		// Store also emits intermediate drag/resize frames. Persist the transaction,
		// not every pointer coordinate. Grid settings live outside the undo stack.
		const gridChanged = committed.settings !== editor.getScene().settings;
		if (kinds.has("history") || gridChanged) save();
		if (kinds.size === 1 && kinds.has("viewport")) {
			zoom.textContent = `${Math.round(editor.zoom * 100)}%`;
		} else if (gridChanged || kinds.size !== 1 || !kinds.has("scene")) update();
	});
	editor.on("editing", update);
	editor.on("link-request", () => show("Link"));
	editor.on("error", report);
	root.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && activePanel) {
			event.preventDefault();
			resume();
		}
		if (event.defaultPrevented) event.stopPropagation();
	});
	stage.addEventListener("pointerdown", closePanel, true);
	if (committed.elements.length) editor.zoomToFit();
	update();
	return {
		setSource(next) {
			if (next === source) return;
			const scene = parseCanvas(next);
			revision++;
			closePanel();
			source = next;
			committed = scene;
			editor.loadScene(scene);
		},
		setReadOnly(value) {
			if (editor.readOnly === value) return;
			revision++;
			closePanel();
			editor.setReadOnly(value);
			editor.store.flush();
			tools.inert = value;
			update();
		},
		destroy() {
			if (destroyed) return;
			destroyed = true;
			revision++;
			themeChanges.disconnect();
			closePanel();
			editor.destroy();
			save();
			window.clearTimeout(timeout);
			root.remove();
		},
	};
}
