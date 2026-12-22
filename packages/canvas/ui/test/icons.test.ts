import { expect, test } from "bun:test";
import { Editor, History, Store } from "@opal/canvas-editor";
import { Window } from "happy-dom";
import { rows } from "../src/catalog";
import { parseCanvas, serializeCanvas } from "../src/file";
import { findIcon, showIcons } from "../src/icons";

function setup() {
	const window = new Window();
	const doc = window.document as unknown as Document;
	const panel = doc.createElement("section");
	const close = doc.createElement("button");
	close.type = "button";
	close.textContent = "Close";
	panel.append(close);
	doc.body.append(panel);
	const store = new Store();
	const history = new History(store);
	// Use the real Editor insertion and history without starting a browser renderer.
	const editor = Object.assign(Object.create(Editor.prototype) as Editor, { store, history, viewCenter: () => [0, 0] });
	const dispose = showIcons(panel, editor, () => dispose());
	const search = panel.querySelector<HTMLInputElement>('input[type="search"]')!;
	const category = panel.querySelector("select")!;
	const page = panel.querySelector<HTMLSelectElement>('[aria-label="Results page"]')!;
	const pager = panel.querySelector<HTMLElement>(".oc-icon-pager")!;
	const [previous, next] = pager.querySelectorAll("button");
	const status = panel.querySelector<HTMLElement>('[role="status"]')!;
	const cards = () => [...panel.querySelectorAll<HTMLButtonElement>(".oc-icon-card")];
	function changePage(index: number) {
		page.selectedIndex = index;
		page.dispatchEvent(new window.Event("change") as unknown as Event);
	}
	function results(group: string, value: string) {
		category.value = group;
		category.dispatchEvent(new window.Event("change") as unknown as Event);
		search.value = value;
		search.dispatchEvent(new window.Event("input") as unknown as Event);
		return cards();
	}
	return {
		window,
		doc,
		panel,
		close,
		search,
		category,
		page,
		previous: previous!,
		next: next!,
		status,
		store,
		history,
		dispose,
		results,
		cards,
		changePage,
	};
}

test("search stays inside the selected category and works for each offline icon group", async () => {
	const fixture = setup();
	try {
		expect(fixture.doc.activeElement).toBe(fixture.search);
		for (const [group, query, key] of [
			["aws", "s3", "aws:amazon-simple-storage-service"],
			["azure", "aks", "azure:kubernetes-services"],
			["gcp", "gke", "gcp:google-kubernetes-engine"],
			["k8s", "hpa", "k8s:horizontalpodautoscaler"],
			["data", "gold layer", "data:gold-layer"],
			["logos", "dbt", "logos:dbt-icon"],
			["logos", "snowflake", "vendors:snowflake"],
			["simple-icons", "github", "simple-icons:github"],
			["lucide", "arrow right", "lucide:arrow-right"],
		] as const) {
			const match = fixture.results(group, query).find((button) => button.title === key);
			expect(match?.querySelector("img")?.getAttribute("src")).toStartWith("data:image/svg+xml,");
		}
		expect(fixture.results("aws", "gold layer")).toEqual([]);
		expect(fixture.panel.querySelector('[role="status"]')?.textContent).toContain("No icons match");
	} finally {
		fixture.dispose();
		await fixture.window.happyDOM.close();
	}
});

test("Snowflake logo inserts as one undoable edit with its own license and editable label", async () => {
	const fixture = setup();
	try {
		const result = fixture.results("logos", "snowflake").find((button) => button.title === "vendors:snowflake");
		if (!result) throw new Error("Missing Snowflake icon");
		result.click();
		expect(fixture.panel.firstElementChild).toBe(fixture.close);
		expect(fixture.search.isConnected).toBe(false);
		const scene = parseCanvas(serializeCanvas(fixture.store.scene));
		const image = scene.elements[0];
		if (image?.type !== "image") throw new Error("Expected a portable image");
		const asset = scene.assets[image.assetId]!;
		expect(image.label?.text).toBe("Snowflake");
		expect(asset.data).toStartWith("<svg");
		expect(asset.source).toEqual({
			iconKey: "vendors:snowflake",
			packId: "vendors",
			license: "Snowflake brand guidelines: official logo package, used unmodified to identify the product",
		});
		expect(fixture.history.undo()).toBe(true);
		expect(fixture.store.scene.elements).toEqual([]);
		expect(fixture.store.scene.assets).toEqual({});
		expect(fixture.history.undo()).toBe(false);
		expect(fixture.history.redo()).toBe(true);
		expect(fixture.store.scene).toEqual(scene);
	} finally {
		fixture.dispose();
		await fixture.window.happyDOM.close();
	}
});

test("source language names resolve exactly to portable assets, with distinct IDs", () => {
	const byName = findIcon(" DBT ");
	const byKey = findIcon("logos:dbt-icon");
	if (!byName || !byKey) throw new Error("Missing dbt icon");
	expect(byName.source).toEqual({ iconKey: "logos:dbt-icon", packId: "logos", license: "CC0-1.0" });
	expect(byName.data).toBe(byKey.data);
	expect(byName.id).not.toBe(byKey.id);
	expect(findIcon("Snowflake")?.source?.iconKey).toBe("vendors:snowflake");
	expect(findIcon("lucide:snowflake")?.source?.iconKey).toBe("lucide:snowflake");
	expect(findIcon("PostgreSQL")?.source?.iconKey).toBe("logos:postgresql");
	expect(findIcon("Arc PostgreSQL")?.source?.iconKey).toBe("azure:arc-postgresql");
	expect(findIcon("snowflake-ish")).toBeUndefined();
	expect(findIcon("logos:dbt")?.source?.iconKey).toBe(rows.find(([key]) => key === "logos:dbt")?.[0]);
	const mart = findIcon("data:mart");
	expect(mart?.source?.iconKey).toBe("data:mart");
	for (const alias of ["mart", " data MART "]) {
		const match = findIcon(alias);
		expect(match?.source).toEqual(mart?.source);
		expect(match?.data).toBe(mart?.data);
	}
});

test("global search puts the intended product first while full IDs disambiguate labels", async () => {
	const fixture = setup();
	try {
		for (const [query, key] of [
			["dbt", "logos:dbt-icon"],
			["snowflake", "vendors:snowflake"],
			["mart", "data:mart"],
			["data mart", "data:mart"],
		] as const) {
			expect(fixture.results("", query)[0]?.title).toBe(key);
		}
		const matches = fixture.results("", "LUCIDE:SNOWFLAKE");
		expect(matches.map((button) => button.title)).toEqual(["lucide:snowflake"]);
		expect(matches[0]?.textContent).toBe("Snowflake");
		expect(matches[0]?.parentElement?.querySelector("code")?.textContent).toBe("lucide:snowflake");
		expect(fixture.panel.textContent).toContain("%% icon A: data:mart");
		expect(fixture.results("logos", "lucide:snowflake")).toEqual([]);
	} finally {
		fixture.dispose();
		await fixture.window.happyDOM.close();
	}
});

test("large packs and broad searches are bounded and can reach their last match", async () => {
	const fixture = setup();
	try {
		const keys = rows.filter((row) => row[3] === "simple-icons").map(([key]) => key);
		expect(keys.length).toBeGreaterThan(3000);
		const first = fixture.results("simple-icons", "").map((button) => button.title);
		const pageSize = first.length;
		expect(pageSize).toBeGreaterThan(1);
		expect(pageSize).toBeLessThanOrEqual(24);
		expect(first).toEqual(keys.slice(0, pageSize));
		expect(fixture.page.hidden).toBe(false);
		expect(fixture.previous.disabled).toBe(true);
		fixture.next.click();
		expect(fixture.cards().map((button) => button.title)).toEqual(keys.slice(pageSize, 2 * pageSize));
		expect(fixture.doc.activeElement).toBe(fixture.cards()[0]!);
		fixture.previous.click();
		expect(fixture.cards().map((button) => button.title)).toEqual(first);
		const lastPage = Math.ceil(keys.length / pageSize) - 1;
		fixture.changePage(lastPage);
		expect(fixture.cards().map((button) => button.title)).toEqual(keys.slice(lastPage * pageSize));
		expect(fixture.status.textContent).toBe(`${lastPage * pageSize + 1}–${keys.length} of ${keys.length} icons`);
		expect(fixture.next.disabled).toBe(true);

		const found = fixture.results("lucide", "arrow");
		expect(fixture.page.selectedIndex).toBe(0);
		expect(found.length).toBe(pageSize);
		const seen = new Set<string>();
		for (let i = 0; i < fixture.page.options.length; i++) {
			for (const button of fixture.cards()) {
				expect(button.title).toStartWith("lucide:");
				expect(seen.has(button.title)).toBe(false);
				seen.add(button.title);
			}
			if (!fixture.next.disabled) fixture.next.click();
		}
		for (const [key] of rows) {
			if (key.startsWith("lucide:") && key.includes("arrow")) expect(seen.has(key)).toBe(true);
		}
		expect(fixture.next.disabled).toBe(true);
		expect(fixture.results("lucide", "lucide:arrow-up").map((button) => button.title)).toEqual(["lucide:arrow-up"]);
		expect(fixture.page.hidden).toBe(true);
		expect(fixture.status.textContent).toBe("1 icon");
	} finally {
		fixture.dispose();
		await fixture.window.happyDOM.close();
	}
});

test("overview offers keyboard navigation and embeds preview art without remote URLs", async () => {
	const fixture = setup();
	try {
		expect(fixture.status.textContent).toBe(`Browse ${rows.length} icons`);
		expect(fixture.panel.querySelectorAll(".oc-icon-group").length).toBe(8);
		const previews = fixture.cards();
		expect(previews.length).toBeLessThanOrEqual(48);
		for (const button of previews) {
			const url = button.querySelector("img")?.getAttribute("src");
			const prefix = "data:image/svg+xml,";
			expect(url).toStartWith(prefix);
			const svg = decodeURIComponent(url!.slice(prefix.length));
			expect(svg).toStartWith("<svg");
			expect(svg).not.toMatch(/(?:\b(?:href|src)\s*=\s*['"]|\burl\(\s*['"]?)(?:https?:)?\/\//i);
		}
		fixture.search.dispatchEvent(
			new fixture.window.KeyboardEvent("keydown", {
				key: "ArrowDown",
				bubbles: true,
				cancelable: true,
			}) as unknown as Event,
		);
		expect(fixture.doc.activeElement).toBe(previews[0]!);

		const browse = [...fixture.panel.querySelectorAll<HTMLButtonElement>(".oc-icon-browse")].find((button) =>
			button.getAttribute("aria-label")?.endsWith("icons in Simple Icons"),
		);
		expect(browse).toBeDefined();
		browse!.focus();
		browse!.click();
		expect(fixture.category.value).toBe("simple-icons");
		expect(fixture.doc.activeElement).toBe(fixture.category);
		expect(fixture.cards()[0]?.title).toStartWith("simple-icons:");

		const credits = fixture.panel.querySelector<HTMLDetailsElement>(".oc-icon-credits")!;
		credits.open = true;
		credits.dispatchEvent(new fixture.window.Event("toggle") as unknown as Event);
		expect(credits.textContent).toContain("Snowflake brand guidelines");
		expect(credits.textContent).toContain("Lucide");
	} finally {
		fixture.dispose();
		await fixture.window.happyDOM.close();
	}
});
