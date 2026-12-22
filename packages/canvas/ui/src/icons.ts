import { makeElement, makeFragment } from "@opal/dom";
import { createSearchIndex, type SearchIndex, type SearchRow } from "@opal/canvas-assets";
import type { Editor } from "@opal/canvas-editor";
import { newId, type InlineAsset } from "@opal/canvas-model";
import { credits as iconCredits, getIcon, packs, rows, trademarks } from "./catalog";

const categories = [
	{ id: "aws", label: "AWS", packs: ["aws"] },
	{ id: "azure", label: "Azure", packs: ["azure"] },
	{ id: "gcp", label: "Google Cloud", packs: ["gcp"] },
	{ id: "k8s", label: "Kubernetes", packs: ["k8s"] },
	{ id: "data", label: "Data pipelines", packs: ["data"] },
	{ id: "logos", label: "Vendor logos", packs: ["vendors", "logos"] },
	{ id: "simple-icons", label: "Simple Icons", packs: ["simple-icons"] },
	{ id: "lucide", label: "Lucide", packs: ["lucide"] },
];
const BROWSE_LIMIT = 6;
const PAGE_SIZE = 24;
const ICON_SIZE = 64;

const packById: ReadonlyMap<string, (typeof packs)[number]> = new Map(packs.map((pack) => [pack.id, pack]));
let names: ReadonlyMap<string, SearchRow> | undefined;

function catalogNames(): ReadonlyMap<string, SearchRow> {
	if (names) return names;
	const lookup = new Map<string, SearchRow>();
	for (const entry of rows) lookup.set(entry[0], entry);
	// A flowchart shorthand must stay stable even when another pack adds the same label or slug.
	lookup.set("dbt", lookup.get("logos:dbt-icon")!);
	lookup.set("snowflake", lookup.get("vendors:snowflake")!);
	lookup.set("mart", lookup.get("data:mart")!);
	lookup.set("data mart", lookup.get("data:mart")!);
	for (const entry of rows) {
		const name = entry[1].trim().toLowerCase();
		if (!lookup.has(name)) lookup.set(name, entry);
	}
	for (const entry of rows) {
		const slug = entry[0].slice(entry[0].indexOf(":") + 1);
		if (!lookup.has(slug)) lookup.set(slug, entry);
	}
	names = lookup;
	return lookup;
}

function iconAsset(key: string, packId: string, icon = getIcon(key)): InlineAsset {
	return {
		id: newId(),
		mime: "image/svg+xml",
		data: icon.svg,
		width: icon.w,
		height: icon.h,
		source: { iconKey: key, packId, license: icon.source?.license ?? packById.get(packId)!.license },
	};
}

/** Resolve a catalog label, slug, or `pack:slug` without fuzzy fallbacks or network I/O. */
export function findIcon(name: string): InlineAsset | undefined {
	const row = catalogNames().get(name.trim().toLowerCase());
	return row && iconAsset(row[0], row[3]);
}

/** Mount the picker in an open host panel, keeping the host's close control in place. */
export function showIcons(panel: HTMLElement, editor: Editor, close: () => void): () => void {
	const doc = panel.ownerDocument;
	function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
		const node = makeElement(doc, tag);
		if (className) node.className = className;
		return node;
	}

	const groups = categories.map((group) => ({
		...group,
		entries: rows.filter((entry) => group.packs.includes(entry[3])),
	}));
	const searchIndexes = new Map<string, SearchIndex>();
	const root = el("div", "oc-icon-picker");
	// The engine's window shortcuts must not treat a Space on a result as canvas panning.
	root.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") event.stopPropagation();
	});
	const fields = el("div", "oc-icon-fields");
	const searchLabel = el("label");
	searchLabel.textContent = "Search icons";
	const search = el("input");
	search.type = "search";
	search.placeholder = "Name, keyword, or icon ID";
	searchLabel.append(search);
	const categoryLabel = el("label");
	categoryLabel.textContent = "Category";
	const category = el("select");
	for (const { id, label } of [{ id: "", label: "All categories" }, ...categories]) {
		const option = el("option");
		option.value = id;
		option.textContent = label;
		category.append(option);
	}
	categoryLabel.append(category);
	fields.append(searchLabel, categoryLabel);
	const status = el("p", "oc-icon-status");
	status.setAttribute("role", "status");
	const page = el("select");
	page.setAttribute("aria-label", "Results page");
	const counter = el("div", "oc-icon-counter");
	counter.append(status, page);
	const hint = el("p", "oc-icon-hint");
	const example = el("code");
	example.textContent = "%% icon A: data:mart";
	hint.append("Flowchart example: ", example);
	const results = el("div", "oc-icon-results");
	const pager = el("div", "oc-icon-pager");
	const previous = el("button");
	previous.type = "button";
	previous.textContent = "Previous";
	const next = el("button");
	next.type = "button";
	next.textContent = "Next";
	pager.append(previous, next);

	const credits = el("details", "oc-icon-credits");
	const summary = el("summary");
	summary.textContent = "Sources, licenses, and trademarks";
	credits.append(summary);
	// Attribution stays available offline; only opening an explicit link can navigate to a source.
	credits.addEventListener("toggle", () => {
		if (!credits.open || credits.childElementCount > 1) return;
		function addTerms(
			name: string,
			terms: { attribution?: string; license: string; licenseUrl: string; sourceUrl: string },
		) {
			const item = el("li");
			const title = el("strong");
			title.textContent = name;
			const license = el("a");
			license.href = terms.licenseUrl;
			license.textContent = terms.license;
			const source = el("a");
			source.href = terms.sourceUrl;
			source.textContent = "Source";
			for (const link of [license, source]) {
				link.target = "_blank";
				link.rel = "noopener noreferrer";
			}
			item.append(title, ": ", terms.attribution ?? "", " ", license, " · ", source);
			attributions.append(item);
		}
		const attributions = el("ul");
		for (const pack of packs) addTerms(pack.name, pack);
		for (const [name, terms] of iconCredits) addTerms(name, terms);
		const notices = el("ul");
		for (const notice of trademarks) {
			const item = el("li");
			item.textContent = notice;
			notices.append(item);
		}
		credits.append(attributions, notices);
	});

	function card([key, name, , packId]: SearchRow): HTMLLIElement {
		const icon = getIcon(key);
		const item = el("li");
		const button = el("button", "oc-icon-card");
		button.type = "button";
		button.title = key;
		const art = el("img", "oc-icon-preview");
		art.width = 32;
		art.height = 32;
		art.loading = "lazy";
		art.decoding = "async";
		art.alt = "";
		art.src = `data:image/svg+xml,${encodeURIComponent(icon.svg)}`;
		const label = el("span");
		label.textContent = name;
		button.append(art, label);
		button.addEventListener("click", () => {
			if (editor.readOnly) return;
			const scale = ICON_SIZE / Math.max(icon.w, icon.h);
			editor.insertImage(iconAsset(key, packId, icon), { w: icon.w * scale, h: icon.h * scale, label: name });
			close();
		});
		const id = el("code", "oc-icon-key");
		id.textContent = key;
		item.append(button, id);
		return item;
	}

	function grid(entries: readonly SearchRow[], start: number, limit: number) {
		const list = el("ul", "oc-icon-grid");
		list.setAttribute("role", "list");
		const end = Math.min(start + limit, entries.length);
		for (let i = start; i < end; i++) list.append(card(entries[i]!));
		return list;
	}

	function preview() {
		const fragment = makeFragment(doc);
		for (const { id, label, entries } of groups) {
			const group = el("section", "oc-icon-group");
			const head = el("div", "oc-icon-group-head");
			const heading = el("h3");
			heading.textContent = label;
			head.append(heading);
			if (entries.length > BROWSE_LIMIT) {
				const browse = el("button", "oc-icon-browse");
				browse.type = "button";
				browse.textContent = `View all ${entries.length}`;
				browse.setAttribute("aria-label", `View all ${entries.length} icons in ${label}`);
				browse.addEventListener("click", () => {
					category.value = id;
					category.focus();
					render();
				});
				head.append(browse);
			}
			group.append(head, grid(entries, 0, BROWSE_LIMIT));
			fragment.append(group);
		}
		results.replaceChildren(fragment);
	}

	function matches(query: string, group: (typeof groups)[number] | undefined): readonly SearchRow[] {
		const candidates = group?.entries ?? rows;
		if (!query) return candidates;
		const lookup = catalogNames();
		const exact = lookup.get(query);
		if (exact?.[0] === query) return !group || group.packs.includes(exact[3]) ? [exact] : [];
		const scope = group?.id ?? "";
		let index = searchIndexes.get(scope);
		if (!index) {
			index = createSearchIndex(candidates);
			searchIndexes.set(scope, index);
		}
		// Preserve the index's cross-pack relevance order instead of regrouping results by provider.
		const hits = index.search(query, { limit: candidates.length }).map(({ key }) => lookup.get(key)!);
		if (exact && (!group || group.packs.includes(exact[3]))) {
			const position = hits.indexOf(exact);
			if (position > 0) hits.splice(position, 1);
			if (position !== 0) hits.unshift(exact);
		}
		return hits;
	}

	let entries: readonly SearchRow[] = [];
	function showPage(number: number) {
		const start = number * PAGE_SIZE;
		const count = entries.length;
		const range = count > PAGE_SIZE ? `${start + 1}–${Math.min(start + PAGE_SIZE, count)} of ` : "";
		status.textContent = count
			? `${range}${count} ${count === 1 ? "icon" : "icons"}`
			: "No icons match. Try a different search or category.";
		page.selectedIndex = number;
		previous.disabled = number === 0;
		next.disabled = start + PAGE_SIZE >= count;
		if (count) results.replaceChildren(grid(entries, start, PAGE_SIZE));
		else results.replaceChildren();
	}

	function render() {
		const query = search.value.trim().toLowerCase();
		const group = groups.find(({ id }) => id === category.value);
		const overview = !group && !query;
		entries = overview ? [] : matches(query, group);
		const pages = Math.ceil(entries.length / PAGE_SIZE);
		page.hidden = pager.hidden = pages <= 1;
		page.replaceChildren();
		if (pages > 1) {
			for (let i = 1; i <= pages; i++) {
				const option = el("option");
				option.textContent = `Page ${i} of ${pages}`;
				page.append(option);
			}
		}
		panel.scrollTop = 0;
		if (overview) {
			status.textContent = `Browse ${rows.length} icons`;
			preview();
		} else showPage(0);
	}

	function step(delta: number) {
		showPage(page.selectedIndex + delta);
		panel.scrollTop = 0;
		results.querySelector<HTMLButtonElement>(".oc-icon-card")?.focus();
	}
	previous.addEventListener("click", () => step(-1));
	next.addEventListener("click", () => step(1));
	page.addEventListener("change", () => showPage(page.selectedIndex));
	search.addEventListener("keydown", (event) => {
		if (event.key !== "ArrowDown" || event.isComposing || event.defaultPrevented) return;
		const first = results.querySelector<HTMLButtonElement>(".oc-icon-card");
		if (!first) return;
		event.preventDefault();
		first.focus();
	});
	search.addEventListener("input", render);
	category.addEventListener("change", render);
	root.append(fields, counter, hint, results, pager, credits);
	panel.append(root);
	render();
	search.focus({ preventScroll: true });
	return () => root.remove();
}
