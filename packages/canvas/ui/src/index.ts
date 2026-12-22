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
	Ellipsis,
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
import { canvasToolbar, toolOverflow } from "./toolbar";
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
	function groupBlock(parent: HTMLElement, label: string) {
		const group = block(parent, "tool-group");
		group.setAttribute("role", "group");
		group.ariaLabel = label;
		return group;
	}
	const toolbar = block(root, "toolbar");
	const tools = block(toolbar, "tools");
	const navigation = groupBlock(tools, "Navigate");
	const drawing = groupBlock(tools, "Draw");
	const secondary = block(toolbar, "secondary");
	const insert = groupBlock(secondary, "Insert");
	const diagrams = groupBlock(secondary, "Diagram");
	const arrangeTools = groupBlock(secondary, "Arrange and style");
	const output = block(toolbar, "output");
	const stage = block(root, "stage");
	stage.setAttribute("role", "application");
	stage.ariaLabel = "Canvas. R for rectangle, A for connector, hold Space to pan. Escape deselects.";
	const footer = block(root, "footer");
	const actions = block(root, "actions");
	const hint = block(root, "hint");
	const panel = block(root, "panel");
	panel.hidden = true;
	panel.setAttribute("role", "region");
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
	let opener: HTMLButtonElement | undefined;
	let disposePanel: (() => void) | undefined;
	const panelButtons = new Map<Panel, HTMLButtonElement>();
	const toolButtons = new Map<ToolId, HTMLButtonElement>();
	function button(
		parent: HTMLElement,
		label: string,
		icon: IconNode | null,
		click: (control: HTMLButtonElement, event: MouseEvent) => void,
		text = false,
	) {
		const control = doc.createElement("button");
		control.type = "button";
		control.className = "oc-button";
		control.title = label;
		control.ariaLabel = label;
		if (icon) control.append(createElement(icon, { width: 17, height: 17, "aria-hidden": "true" }));
		if (!icon) control.append(label);
		else if (text) caption(control, label);
		control.addEventListener("click", (event) => {
			click(control, event);
			// Pointer users go straight back to the canvas; keyboard users keep their toolbar place.
			if (event.detail && panel.hidden && doc.activeElement === control) stage.focus({ preventScroll: true });
		});
		parent.append(control);
		return control;
	}
	function caption(control: HTMLButtonElement, label: string) {
		const span = doc.createElement("span");
		span.textContent = label;
		control.append(span);
	}
	function closePanel() {
		if (activePanel) panelButtons.get(activePanel)?.setAttribute("aria-expanded", "false");
		activePanel = undefined;
		opener = undefined;
		disposePanel?.();
		disposePanel = undefined;
		panel.hidden = true;
		body.replaceChildren();
	}
	function resume() {
		closePanel();
		stage.focus({ preventScroll: true });
	}
	function dismissPanel() {
		const target = opener && overflow.visibleTrigger(opener);
		closePanel();
		(target && !target.disabled && !target.closest("[hidden], [inert]") ? target : stage).focus({
			preventScroll: true,
		});
	}
	button(panelHeader, "Close panel", X, (_, event) => (event.detail ? resume() : dismissPanel()));
	const pick = (tool: ToolId) => {
		editor.setTool(tool);
		resume();
	};
	async function download(format: "svg" | "png" | "pdf" | "opalcanvas") {
		resume();
		exportButton.disabled = true;
		syncToolbar();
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
			if (!destroyed) syncToolbar();
		}
	}
	function show(kind: Panel, initialSource?: string, trigger?: HTMLButtonElement) {
		if (kind === activePanel && initialSource === undefined) return dismissPanel();
		closePanel();
		activePanel = kind;
		opener = trigger;
		panelButtons.get(kind)?.setAttribute("aria-expanded", "true");
		panel.hidden = false;
		title.textContent = kind === "Icons" ? "Architecture icons" : kind;
		panel.ariaLabel = title.textContent;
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
		const control = button(parent, label, icon, (trigger) => show(kind, undefined, trigger));
		if (parent !== actions) caption(control, kind === "Mermaid flowchart" ? "Flowchart" : kind);
		control.setAttribute("aria-expanded", "false");
		panelButtons.set(kind, control);
		return control;
	}
	function toolButton(parent: HTMLElement, tool: ToolId, label: string, icon: IconNode) {
		toolButtons.set(
			tool,
			button(parent, label, icon, () => pick(tool)),
		);
	}
	toolButton(navigation, "select", "Select (V)", MousePointer2);
	toolButton(navigation, "hand", "Pan (H)", Hand);
	const shapesButton = panelButton(drawing, "Shapes", "Shapes", Shapes);
	toolButton(drawing, "connector", "Connector (A)", ArrowUpRight);
	toolButton(drawing, "text", "Text (T)", Type);
	toolButton(drawing, "freedraw", "Draw (P)", Pencil);
	panelButton(insert, "Icons", "Icons", Boxes);
	panelButton(insert, "Note", "Embed note", FileText);
	panelButton(diagrams, "Mermaid flowchart", "Mermaid flowchart", GitFork);
	panelButton(diagrams, "Mermaid", "Mermaid diagram (Pele)", Workflow);
	panelButton(arrangeTools, "Style", "Style", Palette);
	async function arrange() {
		resume();
		try {
			if (await editor.tidy({ animate: false })) editor.zoomToFit();
			else inform("Connect shapes first, or select a different flow to arrange.");
		} catch (error) {
			report(error);
		}
	}
	const layout = button(arrangeTools, "Auto layout", Waypoints, () => void arrange(), true);
	const more = button(output, "More tools", Ellipsis, () => overflow.toggle());
	caption(more, "More");
	const exportButton = panelButton(output, "Export", "Export", Download);
	const history = groupBlock(footer, "History and snapping");
	history.classList.add("oc-history");
	const undo = button(history, "Undo", Undo2, () => editor.undo());
	const redo = button(history, "Redo", Redo2, () => editor.redo());
	const grid = button(history, "Snap to grid (G)", Grid2x2, () => editor.toggleGrid());
	const status = block(footer, "status");
	const view = groupBlock(footer, "Zoom");
	button(view, "Zoom out", Minus, () => editor.zoomBy(0.8));
	const zoom = button(view, "Reset zoom", null, () => editor.zoomReset());
	button(view, "Zoom in", Plus, () => editor.zoomBy(1.25));
	button(view, "Fit to view", Maximize2, () => editor.zoomToFit());
	const edit = button(
		actions,
		"Edit",
		Pencil,
		(trigger) => {
			const data = editor.selected()[0]?.data;
			if (data?.opalMermaid) show("Mermaid", undefined, trigger);
			else if (data?.opalNote) show("Note", undefined, trigger);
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

	const syncToolbar = canvasToolbar(toolbar, "Canvas tools", stage);
	const syncFooter = canvasToolbar(footer, "Canvas history and view", stage);
	const syncActions = canvasToolbar(actions, "Selection actions", stage);
	const overflow = toolOverflow(root, secondary, more, () => syncToolbar());
	const coarse = window.matchMedia("(pointer: coarse)");
	// Below these widths the labelled row no longer fits; 44px touch targets need more room.
	// A hidden pane measures 0 and keeps its last layout.
	function fit(width: number) {
		if (width) overflow.setCompact(width < (coarse.matches ? 920 : 845));
	}
	const resize = new ResizeObserver(([entry]) => {
		if (entry) fit(entry.contentRect.width);
	});
	resize.observe(root);
	fit(root.clientWidth);

	function update() {
		const { tool, selection, scene } = editor.store.state;
		const count = scene.elements.length;
		const first = selection.size === 1 ? editor.store.get(selection.values().next().value!) : undefined;
		const readonly = editor.readOnly;
		const focused = doc.activeElement;
		root.toggleAttribute("data-readonly", readonly);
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
		syncToolbar(focused);
		syncFooter(focused);
		syncActions(focused);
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
			dismissPanel();
		} else if (
			event.key === "Escape" &&
			!event.defaultPrevented &&
			[toolbar, footer, actions].some((bar) => bar.contains(doc.activeElement))
		) {
			event.preventDefault();
			stage.focus({ preventScroll: true });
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
			overflow.close();
			if (panel.contains(doc.activeElement)) resume();
			else closePanel();
			source = next;
			committed = scene;
			editor.loadScene(scene);
		},
		setReadOnly(value) {
			if (editor.readOnly === value) return;
			revision++;
			if (panel.contains(doc.activeElement)) resume();
			else closePanel();
			overflow.close();
			const focused = doc.activeElement;
			tools.inert = value;
			secondary.inert = value;
			more.disabled = value;
			editor.setReadOnly(value);
			editor.store.flush();
			update();
			for (const sync of [syncToolbar, syncFooter, syncActions]) sync(focused);
		},
		destroy() {
			if (destroyed) return;
			destroyed = true;
			revision++;
			themeChanges.disconnect();
			resize.disconnect();
			overflow.close();
			closePanel();
			editor.destroy();
			save();
			window.clearTimeout(timeout);
			root.remove();
		},
	};
}
