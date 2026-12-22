import { makeElement } from "@opal/dom";
import type { XmlElement } from "@opal/canvas-assets";
import { parseSanitizedSvg, serializeSvg } from "@opal/canvas-assets/svg";
import { createImage, inFrame, type Editor } from "@opal/canvas-editor";
import { newId, type ImageElement, type InlineAsset } from "@opal/canvas-model";
import { fontString, wrapText } from "@opal/canvas-render";
import { splitFrontmatter } from "@opal/core/frontmatter";
import { renderDiagram } from "@opal/diagrams";
import MarkdownIt, { type Token } from "markdown-it";
import { invalidXmlChars, isNotePath, validateInlineAsset } from "./file";
import type { CanvasHost } from "./types";

type Kind = "mermaid" | "note" | "link";
type EmbedData = { opalMermaid: string } | { opalNote: string };

// Pele's palette lives in CSS custom properties, which the portable SVG sanitizer
// strips. Resolve their literal defaults in attributes only, never in user labels.
function flattenPalette(root: XmlElement, header: string) {
	const palette = new Map<string, string>();
	for (const match of header.matchAll(/(--_\w+):var\(--pele-[\w-]+,(#[\da-f]+|[\w. -]+)\)/gi)) {
		palette.set(match[1]!, match[2]!);
	}
	function resolve(node: XmlElement) {
		for (const [name, value] of node.attrs) {
			if (!value.includes("var(--_")) continue;
			node.attrs.set(
				name,
				value.replace(/var\((--_\w+)\)/g, (original, key: string) => palette.get(key) ?? original),
			);
		}
		for (const child of node.children) if (child.type === "element") resolve(child);
	}
	resolve(root);
	root.children.unshift({
		type: "element",
		name: "rect",
		children: [],
		attrs: new Map([
			["width", "100%"],
			["height", "100%"],
			["fill", palette.get("--_bg") ?? "#fff"],
		]),
	});
}

function svgAsset(svg: string, width: number, height: number, diagram = false): InlineAsset {
	if (svg.length > 2_000_000) throw new Error("Image too large. Try a smaller diagram.");
	const root = parseSanitizedSvg(svg);
	if (diagram) flattenPalette(root, svg.slice(0, svg.indexOf(">")));
	const asset: InlineAsset = { id: newId(), mime: "image/svg+xml", data: serializeSvg(root), width, height };
	validateInlineAsset(asset);
	return asset;
}

// Keep the asset and its source in the same history entry. A duplicated image can
// still reference the old bytes, so edits always get a fresh asset id.
function place(editor: Editor, asset: InlineAsset, data: EmbedData, target?: ImageElement) {
	const { store } = editor;
	const assets = { ...store.scene.assets, [asset.id]: asset };
	const name = "opalNote" in data ? "note card" : "Mermaid diagram";
	if (!target) {
		const scale = Math.min(1, 560 / Math.max(asset.width, asset.height));
		const w = asset.width * scale;
		const h = asset.height * scale;
		const [cx, cy] = editor.viewCenter();
		const image = createImage(asset, { x: cx - w / 2, y: cy - h / 2, w, h }, store.state.defaults);
		image.data = data;
		const element = inFrame(store.elements, image);
		editor.transact(`Insert ${name}`, () => {
			store.setElements([...store.elements, element], assets);
			editor.select([element.id]);
		});
		return;
	}
	if (!store.elements.some((el) => el !== target && el.type === "image" && el.assetId === target.assetId)) {
		delete assets[target.assetId];
	}
	const scale =
		"opalNote" in data
			? Math.min(target.w / asset.width, 100_000 / asset.height)
			: Math.max(target.w, target.h) / Math.max(asset.width, asset.height);
	const w = asset.width * scale;
	const h = asset.height * scale;
	const patch = {
		assetId: asset.id,
		data: { ...target.data, ...data },
		w,
		h,
		x: target.x + (target.w - w) / 2,
		y: target.y + (target.h - h) / 2,
	};
	editor.transact(`Update ${name}`, () => {
		store.setAssets(assets);
		editor.applyPatches(new Map([[target.id, patch]]));
	});
}

function inlineText(tokens: Token[]) {
	return tokens
		.map((t) => (t.type === "softbreak" || t.type === "hardbreak" ? "\n" : t.content))
		.join("")
		.replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, name: string, alias?: string) => alias ?? name);
}

// A portable, bounded excerpt. Parse Markdown tokens, never render user HTML or
// follow image/link destinations. All note-supplied values become XML text only.
function noteCard(path: string, markdown: string): InlineAsset {
	const excerpt = splitFrontmatter(markdown).body.trimStart().slice(0, 8192);
	const tokens = new MarkdownIt().parse(excerpt, {});
	const width = 384;
	let y = 16;
	let content = "";
	function block(text: string, size: number, bold: boolean, color: string, maxLines: number, code = false) {
		const font = code ? "mono" : "sans";
		const lines = wrapText(text, width - 48, fontString(font, size, bold ? 700 : 400));
		const count = Math.min(lines.length, maxLines);
		for (let i = 0; i < count; i++) {
			const line = lines[i]! + (i === count - 1 && count < lines.length ? "…" : "");
			const escaped = line
				.replace(invalidXmlChars, "")
				.replaceAll("&", "&amp;")
				.replaceAll("<", "&lt;")
				.replaceAll(">", "&gt;");
			y += size + 6;
			content += `<text x="20" y="${y}" font-family="${code ? "monospace" : "system-ui, sans-serif"}" font-size="${size}" font-weight="${bold ? 700 : 400}" fill="${color}">${escaped}</text>`;
		}
		y += 5;
		return count;
	}
	block(path.split("/").pop()!.slice(0, -3), 18, true, "#202832", 2);
	content += `<path d="M20 ${y + 9}h344" stroke="#d5dce5"/>`;
	y += 16;
	let remaining = 12;
	let heading = false;
	let quote = 0;
	let bullet = false;
	for (const token of tokens) {
		if (token.type === "heading_open") heading = true;
		if (token.type === "blockquote_open") quote++;
		if (token.type === "blockquote_close") quote--;
		if (token.type === "list_item_open") bullet = true;
		const code = token.type === "fence" || token.type === "code_block";
		if (!code && token.type !== "inline") continue;
		let text = (code ? token.content : inlineText(token.children ?? [])).trim();
		if (bullet) text = `• ${text}`;
		if (quote) text = `› ${text}`;
		if (text) remaining -= block(text, heading ? 17 : 15, heading, quote ? "#53657b" : "#303b4b", remaining, code);
		if (!remaining) break;
		heading = bullet = false;
	}
	if (remaining === 12) block("Empty note", 15, false, "#53657b", 1);
	if (remaining === 0 || excerpt.length === 8192) block("Excerpt · Open note for full text", 12, false, "#53657b", 1);
	if (path.includes("/")) block(path, 12, false, "#53657b", 2);
	const height = y + 16;
	return svgAsset(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="12" fill="#fff" stroke="#c5ceda"/>${content}</svg>`,
		width,
		height,
	);
}

export function showEmbed(
	panel: HTMLElement,
	editor: Editor,
	host: CanvasHost,
	kind: Kind,
	close: () => void,
	initialSource?: string,
): () => void {
	const doc = panel.ownerDocument;
	const selected = editor.selected();
	const { scene, selection } = editor.store.state;
	const single = selected.length === 1 ? selected[0] : undefined;
	const image = single?.type === "image" ? single : undefined;
	const form = makeElement(doc, "form");
	form.className = "oc-embed";
	const status = makeElement(doc, "div");
	status.className = "oc-embed-message";
	status.id = `oc-embed-${newId()}`;
	status.setAttribute("role", "status");
	const actions = makeElement(doc, "div");
	actions.className = "oc-embed-actions";
	let disposed = false;
	let busy = false;
	const dispose = () => {
		disposed = true;
		form.remove();
	};
	function current() {
		if (disposed) return false;
		if (editor.store.scene !== scene || editor.store.state.selection !== selection) {
			status.textContent = "The canvas or selection changed. Reopen this panel to continue.";
			return false;
		}
		return true;
	}
	function label(title: string, field: HTMLElement) {
		const wrapper = makeElement(doc, "label");
		wrapper.append(title, field);
		form.append(wrapper);
	}
	function action(title: string, value: string) {
		const button = makeElement(doc, "button");
		button.type = "submit";
		button.value = value;
		button.textContent = title;
		actions.append(button);
		return button;
	}
	function submit(run: (action: string) => void | Promise<void>) {
		form.onsubmit = async (event) => {
			event.preventDefault();
			if (busy || !current()) return;
			busy = true;
			actions.setAttribute("aria-busy", "true");
			status.textContent = "";
			try {
				await run(event.submitter?.getAttribute("value") ?? "apply");
			} catch (error) {
				if (!disposed) status.textContent = error instanceof Error ? error.message : String(error);
			} finally {
				busy = false;
				actions.removeAttribute("aria-busy");
			}
		};
	}
	function finish() {
		dispose();
		close();
	}
	function writable() {
		if (editor.readOnly) throw new Error("This canvas is read-only.");
	}

	let focus: HTMLElement | undefined;
	if (kind === "mermaid") {
		const source = initialSource === undefined ? image?.data?.opalMermaid : undefined;
		const target = typeof source === "string" ? image : undefined;
		const field = makeElement(doc, "textarea");
		field.name = "mermaid-source";
		field.rows = 8;
		field.spellcheck = false;
		field.autocapitalize = "off";
		field.value = initialSource ?? (typeof source === "string" ? source : "flowchart LR\n  A[Start] --> B[Finish]");
		field.setAttribute("aria-describedby", status.id);
		label("Mermaid source", field);
		focus = field;
		const preview = makeElement(doc, "img");
		preview.hidden = true;
		preview.alt = "Diagram preview";
		form.append(preview);
		action(target ? "Update diagram" : "Insert diagram", "apply").disabled = !!target?.locked || editor.readOnly;
		if (target?.locked) status.textContent = "Unlock this diagram to edit it.";
		action("Preview", "preview");
		if (target && !editor.readOnly) action("Insert copy", "copy");
		let rendered: { source: string; asset: InlineAsset } | undefined;
		field.oninput = () => {
			preview.hidden = true;
			status.textContent = "";
			field.removeAttribute("aria-invalid");
		};
		submit((command) => {
			const text = field.value;
			if (!rendered || rendered.source !== text) {
				try {
					if (!text.trim()) throw new Error("Enter Mermaid source first.");
					if (text.length > 256_000) throw new Error("Mermaid source must be at most 256,000 characters.");
					const { svg, width, height } = renderDiagram(text);
					rendered = { source: text, asset: svgAsset(svg, width, height, true) };
				} catch (error) {
					field.setAttribute("aria-invalid", "true");
					field.focus();
					throw error;
				}
			}
			if (command === "preview") {
				preview.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rendered.asset.data)}`;
				preview.hidden = false;
				return;
			}
			writable();
			if (target?.locked && command !== "copy") throw new Error("Unlock this diagram to edit it.");
			place(editor, rendered.asset, { opalMermaid: text }, command === "copy" ? undefined : target);
			finish();
		});
	} else if (kind === "link" && selected.length === 0) {
		status.textContent = "Select one or more objects to attach a vault link.";
	} else {
		const target = kind === "note" && isNotePath(image?.data?.opalNote) ? image : undefined;
		const existing = kind === "note" ? target?.data?.opalNote : selected[0]?.data?.opalLink;
		const path =
			isNotePath(existing) && (kind === "note" || selected.every((el) => el.data?.opalLink === existing))
				? existing
				: undefined;
		const paths = new Set(host.listNotes().filter(isNotePath));
		const locked = kind === "note" ? target?.locked : selected.some((el) => el.locked);
		const search = makeElement(doc, "input");
		search.type = "search";
		search.placeholder = "Search by name or folder";
		search.autocomplete = "off";
		label("Find a note", search);
		focus = search;
		const list = makeElement(doc, "select");
		list.size = 6;
		label("Vault notes", list);
		const details = makeElement(doc, "div");
		details.className = "oc-embed-message";
		details.setAttribute("aria-live", "polite");
		form.append(details);
		const apply = action(kind === "note" ? "Insert note" : "Attach link", "apply");
		const open = action("Open note", "open");
		const copy = target && !editor.readOnly ? action("Insert copy", "copy") : undefined;
		if (kind === "link" && selected.some((el) => el.data?.opalLink) && !locked && !editor.readOnly) {
			action("Remove link", "remove");
		}
		function update() {
			const value = list.value;
			if (target) apply.textContent = value === path ? "Refresh note" : "Relink note";
			apply.disabled = !value || !!locked || editor.readOnly;
			open.disabled = !value;
			if (copy) copy.disabled = !value;
			details.textContent =
				value ||
				(list.length ? "Choose a note." : paths.size ? "No matching notes." : "No Markdown notes in this vault.");
		}
		function filter(preferred?: string) {
			const query = search.value.toLowerCase();
			function option(item: string) {
				const node = makeElement(doc, "option");
				node.value = node.textContent = item;
				list.append(node);
			}
			list.replaceChildren();
			if (preferred) option(preferred);
			for (const item of paths) {
				if (item === preferred || !item.toLowerCase().includes(query)) continue;
				option(item);
				if (list.length === 100) break;
			}
			list.selectedIndex = query && list.length ? 0 : -1;
			update();
		}
		const available = path && paths.has(path) ? path : undefined;
		if (available) search.value = available;
		else if (path) status.textContent = `Not in this vault: ${path}. Choose a replacement.`;
		if (locked) status.textContent = "Unlock the selection to edit it.";
		filter(available);
		search.oninput = () => filter();
		list.onchange = update;
		submit(async (command) => {
			const value = list.value;
			if (command !== "remove" && (!isNotePath(value) || !paths.has(value))) {
				throw new Error("Choose a Markdown note in this vault.");
			}
			if (command === "open") {
				host.openNote(value);
				finish();
				return;
			}
			writable();
			if (locked && command !== "copy") throw new Error("Unlock the selection to edit it.");
			if (kind === "link") {
				const link = command === "remove" ? undefined : value;
				editor.transact(link ? "Attach vault link" : "Remove vault link", () => {
					editor.store.update(selection, (el) => {
						if (el.data?.opalLink === link) return null;
						const data = { ...el.data };
						if (link) data.opalLink = link;
						else delete data.opalLink;
						return { data };
					});
				});
			} else {
				status.textContent = "Reading note…";
				const markdown = await host.readNote(value);
				if (!current()) return;
				writable();
				if (value !== list.value) {
					status.textContent = "The note selection changed. Try again.";
					return;
				}
				place(editor, noteCard(value, markdown), { opalNote: value }, command === "copy" ? undefined : target);
			}
			finish();
		});
	}
	const footer = makeElement(doc, "div");
	footer.className = "oc-embed-footer";
	footer.append(actions, status);
	form.append(footer);
	panel.append(form);
	if (focus) focus.focus({ preventScroll: true });
	else {
		form.tabIndex = -1;
		form.setAttribute("aria-describedby", status.id);
		form.focus({ preventScroll: true });
	}
	return dispose;
}
