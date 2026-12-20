import { expect, test } from "bun:test";
import { createShape, History, Store, type Editor } from "@opal/canvas-editor";
import { Window } from "happy-dom";
import { showEmbed } from "../src/embeds";
import { parseCanvas, serializeCanvas } from "../src/file";
import type { CanvasHost } from "../src/types";

function setup() {
	const window = new Window();
	const doc = window.document as unknown as Document;
	const panel = doc.createElement("section");
	doc.body.append(panel);
	const store = new Store();
	const history = new History(store);
	const editor = {
		store,
		readOnly: false,
		selected: () => store.elements.filter((el) => store.state.selection.has(el.id)),
		viewCenter: () => [0, 0],
		transact: history.transact.bind(history),
		select: store.setSelection.bind(store),
		applyPatches: (patches: Parameters<Editor["applyPatches"]>[0]) =>
			store.update(patches.keys(), (el) => patches.get(el.id)!),
	} as unknown as Editor;
	const opened: string[] = [];
	const host: CanvasHost = {
		source: "",
		path: "scratch.opalcanvas",
		onChange: () => {},
		listNotes: () => ["Projects/Status.md", "Projects/Roadmap.md"],
		readNote: async () => "",
		openNote: (path) => opened.push(path),
		saveExport: async () => {},
	};
	const embed = (kind: Parameters<typeof showEmbed>[3]) => showEmbed(panel, editor, host, kind, () => {});
	function button(value: string) {
		return panel.querySelector<HTMLButtonElement>(`button[value="${value}"]`)!;
	}
	async function submit(value = "apply") {
		button(value).click();
		await Promise.resolve();
	}
	function choose(query: string) {
		const search = panel.querySelector<HTMLInputElement>('input[type="search"]')!;
		search.value = query;
		search.dispatchEvent(new window.Event("input") as unknown as Event);
	}
	return { window, panel, store, history, host, opened, embed, button, submit, choose };
}

async function usingPanel(run: (fixture: ReturnType<typeof setup>) => void | Promise<void>) {
	const fixture = setup();
	try {
		await run(fixture);
	} finally {
		await fixture.window.happyDOM.close();
	}
}

test("Mermaid source and inline bytes commit together, with no change for invalid source", () =>
	usingPanel(async (f) => {
		f.embed("mermaid");
		await f.submit();
		const first = f.store.elements[0]!;
		if (first.type !== "image") throw new Error("Expected diagram image");
		const firstBytes = f.store.scene.assets[first.assetId]?.data;
		expect(firstBytes).toContain("Finish");
		expect(firstBytes).not.toContain("var(--_");
		expect(firstBytes).toContain('fill="#f3f3f3"');
		const source = "sequenceDiagram\n  Alice->>Bob: Bonjour";
		f.embed("mermaid");
		const field = f.panel.querySelector("textarea")!;
		expect(field.value).toBe("flowchart LR\n  A[Start] --> B[Finish]");
		field.value = "unrecognized-diagram";
		await f.submit();
		expect(f.store.elements[0]).toBe(first);
		expect(f.history.size).toBe(1);
		expect(field.getAttribute("aria-invalid")).toBe("true");
		field.value = source;
		await f.submit();
		const portable = parseCanvas(serializeCanvas(f.store.scene));
		const updated = portable.elements[0]!;
		if (updated.type !== "image") throw new Error("Expected updated diagram image");
		expect(updated.id).toBe(first.id);
		expect(updated.data?.opalMermaid).toBe(source);
		expect(portable.assets[updated.assetId]?.data).toContain("Bonjour");
		expect(portable.assets[updated.assetId]?.data).not.toContain("var(--_");
		expect(portable.assets[updated.assetId]?.data).toContain('stroke="#1f1f1f"');
		f.history.undo();
		expect(f.store.elements[0]).toBe(first);
		expect(f.store.scene.assets[first.assetId]?.data).toBe(firstBytes);
		f.history.redo();
		expect(f.store.elements[0]?.data?.opalMermaid).toBe(source);
	}));

test("note cards store a formatted, safe offline excerpt and can refresh, relink, and open", () =>
	usingPanel(async (f) => {
		f.host.readNote = async () =>
			'---\nsecret: not rendered\n---\n# Current status\n\n- **Ready** for [[Qa|QA]]\n\n<img onerror="run()">\n\n![snapshot](https://example.test/remote)';
		f.embed("note");
		f.choose("status");
		await f.submit();
		const first = f.store.elements[0]!;
		if (first.type !== "image") throw new Error("Expected note image");
		const bytes = f.store.scene.assets[first.assetId]?.data ?? "";
		expect(bytes).toContain("Current status");
		expect(bytes).toContain("• Ready for QA");
		expect(bytes).not.toMatch(/<(?:img|image|script)\b|https:\/\/example\.test|secret/);
		f.host.readNote = async (path) => (path.endsWith("Roadmap.md") ? "Future plans" : "Latest status");
		f.embed("note");
		expect(f.button("apply").textContent).toBe("Refresh note");
		await f.submit();
		f.embed("note");
		f.choose("roadmap");
		expect(f.button("apply").textContent).toBe("Relink note");
		await f.submit();
		const relinked = f.store.elements[0]!;
		if (relinked.type !== "image") throw new Error("Expected relinked note image");
		expect(relinked.id).toBe(first.id);
		expect(relinked.data?.opalNote).toBe("Projects/Roadmap.md");
		expect(f.store.scene.assets[relinked.assetId]?.data).toContain("Future plans");
		f.embed("note");
		await f.submit("open");
		expect(f.opened).toEqual(["Projects/Roadmap.md"]);
		f.history.undo();
		expect(f.store.elements[0]?.data?.opalNote).toBe("Projects/Status.md");
	}));

test("changing the selection or closing the panel discards a late note read", () =>
	usingPanel(async (f) => {
		const shape = createShape("rectangle", { x: 0, y: 0, w: 40, h: 40 }, f.store.state.defaults);
		f.store.setElements([shape]);
		for (const change of ["close", "selection"]) {
			const pending = Promise.withResolvers<string>();
			f.host.readNote = () => pending.promise;
			const dispose = f.embed("note");
			f.choose("status");
			await f.submit();
			if (change === "close") dispose();
			else f.store.setSelection([shape.id]);
			pending.resolve("Arrived after the user moved on");
			await pending.promise;
			expect(f.store.elements).toEqual([shape]);
			expect(f.history.canUndo).toBe(false);
			dispose();
		}
	}));

test("vault links reject paths outside the vault and leave other selected metadata untouched", () =>
	usingPanel(async (f) => {
		const shape = createShape("rectangle", { x: 0, y: 0, w: 40, h: 40 }, f.store.state.defaults);
		shape.data = { integration: true };
		shape.link = "https://example.test/";
		const other = { ...shape, id: "other", data: undefined };
		f.store.setElements([shape, other]);
		f.store.setSelection([shape.id, other.id]);
		f.host.listNotes = () => [
			"../Secrets.md",
			"https://example.test/malicious.md",
			"Projects/%2FSecrets.md",
			"Projects/Status.md",
		];
		f.embed("link");
		expect([...f.panel.querySelectorAll("option")].map((o) => o.value)).toEqual(["Projects/Status.md"]);
		f.choose("status");
		await f.submit();
		expect(f.store.elements.map((el) => el.data?.opalLink)).toEqual(["Projects/Status.md", "Projects/Status.md"]);
		f.embed("link");
		await f.submit("open");
		expect(f.opened).toEqual(["Projects/Status.md"]);
		f.embed("link");
		await f.submit("remove");
		expect(f.store.elements[0]?.data).toEqual({ integration: true });
		expect(f.store.elements[0]?.link).toBe("https://example.test/");
		expect(f.store.elements[1]?.data?.opalLink).toBeUndefined();
		f.history.undo();
		expect(f.store.elements.map((el) => el.data?.opalLink)).toEqual(["Projects/Status.md", "Projects/Status.md"]);
	}));
