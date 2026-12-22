import { makeElement } from "@opal/dom";
import { intrinsicSize, parseSanitizedSvg, serializeSvg } from "@opal/canvas-assets";
import type { Editor } from "@opal/canvas-editor";
import { toFlowchart } from "@opal/canvas-formats/mermaid-export";
import { fromFlowchart } from "@opal/canvas-formats/mermaid-import";
import {
	createScene,
	newId,
	sceneBounds,
	type Element,
	type Id,
	type InlineAsset,
	type Scene,
	type Vec2,
} from "@opal/canvas-model";
import { validateScene } from "./file";
import { findIcon } from "./icons";
import type { CanvasHost } from "./types";

export const MAX_FLOW_SOURCE = 1_000_000;
const MAX_SVG = 128_000;
const MAX_GRAPH_TEXT = 64_000;
const SVG_MARKER = "opalFlowSvg";
const NODE_ID = /^[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*$/u;
const ICON = /^\s*%%\s*icon\s+([^\s:]+)\s*:\s*(.+?)\s*$/i;
const SVG = /^\s*%%\s*svg\s+([a-z0-9][a-z0-9-]{0,62})\s*:\s*([A-Za-z0-9+/]+={0,2})\s*$/i;
const LOCAL = "local:";

const EXAMPLE = `flowchart LR
  Raw[(Raw events)] --> Transform[dbt models]
  Transform --> Warehouse[Snowflake]
  Warehouse --> Mart[Data mart]
  %% icon Transform: dbt
  %% icon Warehouse: snowflake
  %% icon Mart: data:mart
`;

function checkLength(text: string, limit = MAX_FLOW_SOURCE) {
	if (text.length > limit) throw new Error(`Flowchart source exceeds ${limit.toLocaleString("en-US")} characters.`);
}

function encodeSvg(svg: string): string {
	const bytes = new TextEncoder().encode(svg);
	if (bytes.length > MAX_SVG) throw new Error("SVG exceeds 128 KB.");
	let binary = "";
	for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
	return btoa(binary);
}

function decodeSvg(base64: string): string {
	if (base64.length > Math.ceil(MAX_SVG / 3) * 4) throw new Error("SVG exceeds 128 KB.");
	const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
	if (bytes.length > MAX_SVG) throw new Error("SVG exceeds 128 KB.");
	return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function customSvg(source: string): InlineAsset {
	if (source.length > MAX_SVG) throw new Error("SVG exceeds 128 KB.");
	const root = parseSanitizedSvg(source);
	if (!root.children.some((child) => child.type === "element")) throw new Error("SVG has no supported artwork.");
	const { w, h } = intrinsicSize(root) ?? { w: 100, h: 100 };
	const asset = { id: newId(), mime: "image/svg+xml", data: serializeSvg(root), width: w, height: h } as const;
	// Use exactly the same boundary as a saved canvas, including internal SVG reference limits.
	validateScene({ ...createScene(), assets: { [asset.id]: asset } });
	return asset;
}

function sourceLines(text: string): string[] {
	checkLength(text);
	return text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
}

/** Parse the Opal comment hints, then lay out only the supported flowchart syntax. */
export function readFlow(text: string): Scene {
	const hints = new Map<string, string>();
	const custom = new Map<string, InlineAsset>();
	const graphLines: string[] = [];
	for (const line of sourceLines(text)) {
		if (/^\s*%%\s*svg\b/i.test(line)) {
			const match = SVG.exec(line);
			if (!match) throw new Error("Invalid SVG comment. Use Add SVG to embed a local file.");
			const name = match[1]!;
			if (custom.has(name)) throw new Error(`Duplicate SVG “${name}”.`);
			if (custom.size >= 150) throw new Error("Flowcharts support up to 150 SVG definitions.");
			try {
				custom.set(name, customSvg(decodeSvg(match[2]!)));
			} catch (error) {
				throw new Error(`Invalid SVG “${name}”: ${errorMessage(error)}`);
			}
			continue;
		}
		if (/^\s*%%\s*icon\b/i.test(line)) {
			const match = ICON.exec(line);
			if (!match || !NODE_ID.test(match[1]!))
				throw new Error("Invalid icon comment. Use “%% icon A: dbt” with a node ID.");
			const id = match[1]!;
			if (hints.has(id)) throw new Error(`Multiple icons specified for node “${id}”.`);
			if (hints.size >= 150) throw new Error("Flowcharts support up to 150 icon mappings.");
			hints.set(id, match[2]!);
		}
		graphLines.push(line);
	}
	const graphText = graphLines.join("\n");
	checkLength(graphText, MAX_GRAPH_TEXT);
	const resolved = new Map<string, InlineAsset>();
	const bundled = new Map<string, InlineAsset>();
	const icons = new Map<string, InlineAsset>();
	for (const [id, name] of hints) {
		const local = name.startsWith(LOCAL);
		const key = local ? name : name.toLowerCase();
		let asset = resolved.get(key);
		if (!asset) {
			asset = local ? custom.get(name.slice(LOCAL.length)) : findIcon(name);
			if (!asset)
				throw new Error(
					`Unknown icon “${name}” on node “${id}”. Use a name from Architecture icons or add a local SVG.`,
				);
			if (asset.source) {
				const canonical = asset.source.iconKey;
				const indexed = bundled.get(canonical);
				if (indexed) asset = indexed;
				else bundled.set(canonical, asset);
			}
			resolved.set(key, asset);
		}
		icons.set(id, asset);
	}
	const scene = fromFlowchart(graphText, icons);
	const customIds = new Set([...custom.values()].map((asset) => asset.id));
	for (const el of scene.elements) {
		if (el.type === "image" && customIds.has(el.assetId)) el.data = { [SVG_MARKER]: true };
	}
	validateScene(scene);
	return scene;
}

/** Insert or update the hint for one node; keep the artwork self-contained in the draft. */
export function addFlowSvg(text: string, node: string, filename: string, svg: string): string {
	if (!NODE_ID.test(node)) throw new Error("Enter a Mermaid node ID, such as Transform.");
	const lines = sourceLines(text);
	const base64 = encodeSvg(customSvg(svg).data);
	const stem = filename
		.replace(/\.svg$/i, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 48);
	const definitions = new Map<string, string>();
	for (const line of lines) {
		const match = SVG.exec(line);
		if (match) definitions.set(match[1]!, match[2]!);
	}
	const baseName = `custom-${stem || "icon"}`;
	let name = [...definitions].find(([, bytes]) => bytes === base64)?.[0] ?? baseName;
	for (let suffix = 2; definitions.has(name) && definitions.get(name) !== base64; suffix++)
		name = `${baseName}-${suffix}`;
	let wroteHint = false;
	const hint = `  %% icon ${node}: ${LOCAL}${name}`;
	const output = lines.flatMap((line) => {
		if (ICON.exec(line)?.[1] !== node) return [line];
		if (wroteHint) return [];
		wroteHint = true;
		return [hint];
	});
	if (!wroteHint) output.push(hint);
	if (!definitions.has(name)) output.push(`  %% svg ${name}: ${base64}`);
	const result = `${output.join("\n").trimEnd()}\n`;
	checkLength(result);
	return result;
}

function isGraphNode(scene: Scene, el: Element): boolean {
	if (el.type === "shape" || el.type === "table") return true;
	if (el.type !== "image" || el.data?.opalMermaid !== undefined || el.data?.opalNote !== undefined) return false;
	const asset = scene.assets[el.assetId];
	return asset?.mime === "image/svg+xml" && !!asset.data && (!!asset.source || el.data?.[SVG_MARKER] === true);
}

export interface FlowDraft {
	source: string;
	graph: Scene;
	nodeCount: number;
}

/** Read selected nodes (and selected frames' nodes), or the graph on the board if nothing is selected. */
export function writeFlow(scene: Scene, selection: ReadonlySet<Id>): FlowDraft {
	const nodes = scene.elements.filter(
		(el) =>
			isGraphNode(scene, el) &&
			(!selection.size || selection.has(el.id) || (el.frameId !== undefined && selection.has(el.frameId))),
	);
	if (!nodes.length)
		throw new Error(
			selection.size ? "Select flowchart nodes or a frame containing them." : "No flowchart nodes on the canvas.",
		);
	if (nodes.length > 150) throw new Error("Select up to 150 nodes to export as Mermaid.");
	const nodeIds = new Set(nodes.map((el) => el.id));
	const frames = new Set(nodes.flatMap((el) => (el.frameId === undefined ? [] : [el.frameId])));
	const elements = scene.elements.filter(
		(el) =>
			nodeIds.has(el.id) ||
			frames.has(el.id) ||
			(el.type === "connector" &&
				el.start &&
				el.end &&
				nodeIds.has(el.start.elementId) &&
				nodeIds.has(el.end.elementId)),
	);
	if (elements.length - nodes.length - frames.size > 300) throw new Error("Select a graph with up to 300 connectors.");
	if (frames.size > 30) throw new Error("Select a graph with up to 30 subgraphs.");
	const assets: Scene["assets"] = {};
	for (const el of nodes) if (el.type === "image") assets[el.assetId] = scene.assets[el.assetId]!;
	const graph = { ...createScene(), elements, assets };
	const hints = new Map<string, string>();
	const local = new Map<string, string>();
	let source = toFlowchart(graph, {
		iconHint: (node) => {
			const known = hints.get(node.assetId);
			if (known) return known;
			const asset = assets[node.assetId]!;
			const packed = asset.source && findIcon(asset.source.iconKey);
			if (packed && packed.data === asset.data) {
				hints.set(node.assetId, packed.source!.iconKey);
				return packed.source!.iconKey;
			}
			const bytes = asset.data!;
			let name = local.get(bytes);
			if (!name) {
				name = `custom-${local.size + 1}`;
				local.set(bytes, name);
			}
			const hint = `${LOCAL}${name}`;
			hints.set(node.assetId, hint);
			return hint;
		},
	});
	checkLength(source, MAX_GRAPH_TEXT);
	for (const [svg, name] of local) {
		source += `  %% svg ${name}: ${encodeSvg(svg)}\n`;
		checkLength(source);
	}
	return { source, graph, nodeCount: nodes.length };
}

function replacementProblem(current: Scene, target: Scene): string | undefined {
	const elements = new Map(current.elements.map((el) => [el.id, el]));
	const ids = new Set(target.elements.map((el) => el.id));
	if (
		target.elements.some((el) => elements.get(el.id) !== el) ||
		Object.values(target.assets).some((asset) => current.assets[asset.id] !== asset)
	) {
		return "The graph changed on the canvas. Read it again before replacing it.";
	}
	if (
		target.elements.some(
			(el) =>
				el.locked ||
				el.groupIds.length ||
				el.type === "table" ||
				Object.keys(el.data ?? {}).some((key) => key !== SVG_MARKER),
		)
	) {
		return "This graph contains locked or grouped items, tables, links, or other canvas-only data. Insert a new graph instead.";
	}
	for (const el of current.elements) {
		if (ids.has(el.id)) continue;
		if (
			(el.frameId && ids.has(el.frameId)) ||
			(el.type === "connector" && ((el.start && ids.has(el.start.elementId)) || (el.end && ids.has(el.end.elementId))))
		) {
			return "This graph shares a frame or connector with other items. Select the whole graph or insert a new one instead.";
		}
	}
	return undefined;
}

/** Stage a complete edit before mutating the store, including validation of the merged board. */
export function placeFlow(current: Scene, incoming: Scene, at: Vec2, target?: Scene): { scene: Scene; ids: Id[] } {
	if (target) {
		const reason = replacementProblem(current, target);
		if (reason) throw new Error(reason);
	}
	const bounds = sceneBounds(incoming.elements)!;
	const previous = target && sceneBounds(target.elements);
	const dx = previous ? previous.x - bounds.x : at[0] - bounds.x - bounds.w / 2;
	const dy = previous ? previous.y - bounds.y : at[1] - bounds.y - bounds.h / 2;
	const drawn = incoming.elements.map((el) => ({ ...el, x: el.x + dx, y: el.y + dy }));
	const ids = drawn.map((el) => el.id);
	const removed = new Set(target?.elements.map((el) => el.id));
	const elements = current.elements.filter((el) => !removed.has(el.id));
	const first = target ? current.elements.findIndex((el) => removed.has(el.id)) : elements.length;
	elements.splice(first, 0, ...drawn);
	const assets = { ...current.assets, ...incoming.assets };
	if (target && Object.keys(target.assets).length) {
		const used = new Set(elements.flatMap((el) => (el.type === "image" ? [el.assetId] : [])));
		for (const id of Object.keys(target.assets)) if (!used.has(id)) delete assets[id];
	}
	const scene = { ...current, elements, assets };
	validateScene(scene);
	return { scene, ids };
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function showFlow(
	panel: HTMLElement,
	editor: Editor,
	host: CanvasHost,
	close: () => void,
	initialSource?: string,
): () => void {
	const doc = panel.ownerDocument;
	const root = makeElement(doc, "div");
	root.className = "oc-flow";
	root.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") event.stopPropagation();
	});
	function button(label: string, action: () => void, parent: HTMLElement): HTMLButtonElement {
		const el = makeElement(doc, "button");
		el.type = "button";
		el.className = "oc-button";
		el.textContent = label;
		el.addEventListener("click", action);
		parent.append(el);
		return el;
	}
	function paragraph(text: string, parent: HTMLElement) {
		const el = makeElement(doc, "p");
		el.textContent = text;
		parent.append(el);
		return el;
	}
	function row(parent: HTMLElement) {
		const el = makeElement(doc, "div");
		el.className = "oc-flow-actions";
		parent.append(el);
		return el;
	}
	function picker(accept: string, parent: HTMLElement, select: (file: File) => void) {
		const el = makeElement(doc, "input");
		el.type = "file";
		el.accept = accept;
		el.hidden = true;
		el.addEventListener("change", () => {
			const file = el.files?.[0];
			el.value = "";
			if (file) select(file);
		});
		parent.append(el);
		return el;
	}

	const label = makeElement(doc, "label");
	label.textContent = "Mermaid source";
	const input = makeElement(doc, "textarea");
	input.rows = 10;
	input.maxLength = MAX_FLOW_SOURCE;
	input.wrap = "off";
	input.spellcheck = false;
	input.autocapitalize = "off";
	input.value = initialSource && initialSource.length > MAX_FLOW_SOURCE ? "" : (initialSource ?? EXAMPLE);
	label.append(input);
	root.append(label);
	const files = row(root);
	let draft: FlowDraft | undefined;
	let replaceSelected = false;
	let replaceProblem: string | undefined;
	let disposed = false;
	let busy = false;
	button("Open .mmd…", () => open.click(), files);
	button(
		"From canvas",
		() => {
			if (busy) return;
			try {
				const { selection } = editor.store.state;
				draft = writeFlow(editor.getScene(), selection);
				replaceSelected = selection.size > 0;
				replaceProblem = replaceSelected ? replacementProblem(editor.getScene(), draft.graph) : undefined;
				input.value = draft.source;
				input.removeAttribute("aria-invalid");
				input.setSelectionRange(0, 0);
				input.focus();
				status(
					`Read ${draft.nodeCount} ${draft.nodeCount === 1 ? "node" : "nodes"} ${replaceSelected ? "from the selection" : "from the canvas"}.`,
				);
			} catch (error) {
				status(errorMessage(error), true);
			}
			refresh();
		},
		files,
	).title = "Read selected graph nodes, or the whole graph if nothing is selected";
	const open = picker(
		".mmd,text/plain",
		root,
		(file) =>
			void run(async () => {
				if (file.size > MAX_FLOW_SOURCE * 4) throw new Error("Mermaid file is too large.");
				const source = await file.text();
				if (disposed) return;
				checkLength(source);
				draft = undefined;
				input.value = source;
				input.removeAttribute("aria-invalid");
				input.setSelectionRange(0, 0);
				input.focus();
				status(`Opened ${file.name}.`);
			}),
	);

	const details = makeElement(doc, "details");
	const summary = makeElement(doc, "summary");
	summary.textContent = "Node icons";
	details.append(summary);
	paragraph(
		"Add a comment like %% icon Transform: dbt. Use a name from Architecture icons or attach an SVG file to a node ID.",
		details,
	);
	const svgControls = row(details);
	const nodeLabel = makeElement(doc, "label");
	nodeLabel.textContent = "Node ID";
	const nodeId = makeElement(doc, "input");
	nodeId.type = "text";
	nodeId.placeholder = "Transform";
	nodeId.maxLength = 256;
	nodeId.spellcheck = false;
	nodeId.autocapitalize = "off";
	nodeLabel.append(nodeId);
	svgControls.append(nodeLabel);
	button(
		"Add SVG…",
		() => {
			if (!NODE_ID.test(nodeId.value.trim())) {
				status("Enter a Mermaid node ID, such as Transform.", true);
				nodeId.focus();
			} else upload.click();
		},
		svgControls,
	);
	const upload = picker(
		".svg,image/svg+xml",
		details,
		(file) =>
			void run(async () => {
				if (file.size > MAX_SVG) throw new Error("SVG exceeds 128 KB.");
				const svg = await file.text();
				if (disposed) return;
				const id = nodeId.value.trim();
				const result = addFlowSvg(input.value, id, file.name, svg);
				const hint = result.indexOf(`\n  %% icon ${id}: ${LOCAL}`) + 1;
				input.value = result;
				input.removeAttribute("aria-invalid");
				input.focus();
				input.setSelectionRange(hint, result.indexOf("\n", hint));
				status(`Attached ${file.name} to ${id}. The SVG travels with this source.`);
			}),
	);
	root.append(details);

	const apply = row(root);
	const insert = button("Insert graph", () => void draw(false), apply);
	insert.classList.add("oc-flow-primary");
	const replace = button("Replace graph", () => void draw(true), apply);
	const explain = paragraph("", root);
	explain.className = "oc-flow-help";
	const exportActions = row(root);
	button(
		"Copy source",
		() => {
			const clipboard = doc.defaultView?.navigator.clipboard;
			if (!clipboard) {
				selectForCopy();
				return;
			}
			void run(async () => {
				checkLength(input.value);
				try {
					await clipboard.writeText(input.value);
					status("Copied Mermaid source.");
				} catch {
					if (!disposed) selectForCopy();
				}
			});
		},
		exportActions,
	);
	button(
		"Download .mmd",
		() =>
			void run(async () => {
				checkLength(input.value);
				const name = (host.path.split("/").pop() || "Canvas").replace(/\.opalcanvas$/i, "");
				await host.saveExport(`${name}.mmd`, new Blob([input.value], { type: "text/plain;charset=utf-8" }));
				status(`Saved ${name}.mmd.`);
			}),
		exportActions,
	);
	const message = paragraph("", root);
	message.className = "oc-flow-status";
	message.setAttribute("role", "status");
	message.setAttribute("aria-atomic", "true");

	function selectForCopy() {
		input.focus();
		input.select();
		status("Source selected. Use your keyboard shortcut to copy it.");
	}
	function status(text: string, error = false) {
		if (disposed) return;
		message.textContent = text;
		message.classList.toggle("oc-flow-error", error);
	}
	function refresh() {
		insert.disabled = busy || editor.readOnly || !input.value.trim();
		replace.hidden = !draft;
		replace.disabled = insert.disabled || !replaceSelected || !!replaceProblem;
		explain.textContent = !draft
			? "Insert adds editable nodes and connectors without replacing anything."
			: !replaceSelected
				? "To replace a graph, select its nodes or a frame, then read From canvas again."
				: (replaceProblem ?? "Replace redraws only the loaded selection and can be undone.");
	}
	async function run(action: () => void | Promise<void>) {
		if (busy || disposed) return;
		busy = true;
		const buttons = [...root.querySelectorAll("button")];
		buttons.forEach((el) => {
			el.disabled = true;
		});
		input.readOnly = true;
		nodeId.readOnly = true;
		try {
			await action();
		} catch (error) {
			status(errorMessage(error), true);
		} finally {
			busy = false;
			if (!disposed) {
				buttons.forEach((el) => {
					el.disabled = false;
				});
				input.readOnly = false;
				nodeId.readOnly = false;
				refresh();
			}
		}
	}
	async function draw(replacing: boolean) {
		if (editor.readOnly || (replacing && (!draft || !replaceSelected))) return;
		await run(() => {
			let incoming: Scene;
			try {
				incoming = readFlow(input.value);
			} catch (error) {
				input.setAttribute("aria-invalid", "true");
				input.focus({ preventScroll: true });
				throw error;
			}
			const { scene, ids } = placeFlow(
				editor.getScene(),
				incoming,
				editor.viewCenter(),
				replacing ? draft?.graph : undefined,
			);
			editor.transact(replacing ? "Replace Mermaid graph" : "Insert Mermaid graph", () => {
				editor.store.setElements(scene.elements, scene.assets);
				editor.select(ids);
			});
			editor.zoomToSelection();
			close();
		});
	}

	input.addEventListener("input", () => {
		input.removeAttribute("aria-invalid");
		status("");
		refresh();
	});
	input.addEventListener("paste", (event) => {
		const pasted = event.clipboardData?.getData("text/plain");
		if (pasted && input.value.length - (input.selectionEnd - input.selectionStart) + pasted.length > MAX_FLOW_SOURCE) {
			event.preventDefault();
			status("Pasted Mermaid source is too large.", true);
		}
	});
	panel.append(root);
	if (initialSource && initialSource.length > MAX_FLOW_SOURCE) status("Pasted Mermaid source is too large.", true);
	refresh();
	const unsubscribe = editor.store.subscribe((kinds) => {
		if (kinds.has("scene") && draft && replaceSelected)
			replaceProblem = replacementProblem(editor.getScene(), draft.graph);
		if (kinds.has("scene") || kinds.has("tool")) refresh();
	});
	input.focus({ preventScroll: true });
	return () => {
		disposed = true;
		unsubscribe();
		root.remove();
	};
}
