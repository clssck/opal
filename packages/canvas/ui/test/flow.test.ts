import { expect, test } from "bun:test";
import { createImage, createText, History, Store, type Editor } from "@opal/canvas-editor";
import { createScene, type Scene } from "@opal/canvas-model";
import { renderDiagram } from "@opal/diagrams";
import { Window } from "happy-dom";
import { parseCanvas, serializeCanvas } from "../src/file";
import { addFlowSvg, MAX_FLOW_SOURCE, placeFlow, readFlow, showFlow, writeFlow } from "../src/flow";
import type { CanvasHost } from "../src/types";

const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 42 21">
  <script>discard me</script>
  <path id="part" onclick="discardMe()" fill="#fc0" d="M0 0h42v21H0z"/>
  <use href="#part"/>
</svg>`;
const chart = `flowchart LR
  Load["Raw %% events"] -->|"read #124; #quot;quoted#quot;"| Run[Transform]
  subgraph Warehouse["Team #quot;A#quot;"]
    Ship[Snowflake]
    Model@{ shape: doc, label: "model {a} #35;quot;" }
  end
  Run --> Ship --> Model
  style Model fill:#0077aaaa,stroke-width:1.75px
  %% icon Ship: snowflake
  %% icon Run: dbt`;
const all = new Set<string>();

function imageAssets(scene: Scene) {
	return scene.elements.flatMap((el) =>
		el.type === "image" ? [[el.label?.text, scene.assets[el.assetId]!] as const] : [],
	);
}

test("unlabeled shapes stay blank through Mermaid export and render in Pele", () => {
	const scene = readFlow("flowchart LR\n  A[(DB)] --> B{Check} --> C[Result] --> D[Published]");
	for (const el of scene.elements) {
		if (el.type === "shape" && el.label?.text !== "Published") delete el.label;
	}
	const { source } = writeFlow(scene, all);
	expect(renderDiagram(source).svg).toContain("Published");
	const nodes = readFlow(source).elements.filter((el) => el.type === "shape");
	expect(nodes.map((el) => [el.shape, el.label?.text])).toEqual([
		["cylinder", ""],
		["diamond", ""],
		["rectangle", ""],
		["rectangle", "Published"],
	]);
});

test("portable source roundtrips quoted labels, subgraphs, catalog icons and shared sanitized SVG bytes", () => {
	const withLocal = addFlowSvg(addFlowSvg(chart, "Load", "Inputs.svg", art), "Run", "Again.svg", art);
	const first = parseCanvas(serializeCanvas(readFlow(withLocal)));
	const firstAssets = new Map(imageAssets(first));
	expect(firstAssets.get("Raw %% events")).toBe(firstAssets.get("Transform"));
	expect(firstAssets.get("Raw %% events")?.data).toContain('<use href="#part"');
	expect(firstAssets.get("Raw %% events")?.data).not.toMatch(/script|onclick|discard/);
	expect(firstAssets.get("Snowflake")?.source?.iconKey).toBe("vendors:snowflake");
	const portable = writeFlow(first, all).source;
	expect(portable.match(/^\s*%% svg /gm)).toHaveLength(1);
	expect(portable.match(/^\s*%% icon /gm)).toHaveLength(3);
	expect(portable).toMatch(/%% icon n\d+: vendors:snowflake/);
	const second = readFlow(portable);
	expect(new Map(imageAssets(second)).get("Transform")?.data).toBe(firstAssets.get("Transform")?.data);
	expect(second.elements.find((el) => el.type === "connector")?.label?.text).toBe('read | "quoted"');
	expect(second.elements.find((el) => el.type === "shape")).toMatchObject({
		label: { text: "model {a} #quot;" },
		style: { fill: "#0077aaaa", strokeWidth: 1.75 },
	});
	expect(second.elements.find((el) => el.type === "frame")?.name).toBe('Team "A"');
	expect(writeFlow(second, all).source).toBe(portable);
});

test("every explicit catalog icon is resolved even after the legacy importer’s lookup cap", () => {
	const ids = Array.from({ length: 63 }, (_, i) => `A${i}`);
	const source = `flowchart TB\n${ids.map((id) => `${id}[dbt]\n%% icon ${id}: ${id === "A0" ? "dbt" : "logos:dbt-icon"}`).join("\n")}`;
	const scene = readFlow(source);
	expect(imageAssets(scene)).toHaveLength(63);
	expect(Object.values(scene.assets).map((asset) => asset.source?.iconKey)).toEqual(["logos:dbt-icon"]);
});

test("partial statements, unsupported types, malformed or unsafe SVG and unknown hints fail before drawing", () => {
	const fan = Array.from({ length: 18 }, (_, i) => `A${i}`).join(" & ");
	const graph = "flowchart LR\nA --> B";
	for (const [source, error] of [
		["sequenceDiagram\nA->>B: Hello", /Expected a Mermaid flowchart/],
		[`${graph}\nB -->`, /Unsupported or incomplete/],
		[`${graph}\nA oops`, /Unsupported or incomplete/],
		[`${graph}\nA --> B &`, /Unsupported or incomplete/],
		[`${graph}\nA@{ img: "https://example.test/asset.svg" }`, /Unsupported shape/],
		[`${graph}\nB@{ shape: not-a-shape }`, /Unsupported shape/],
		[`${graph}\nlinkStyle 0 stroke:#fff`, /Unsupported or incomplete/],
		[`${graph}\nsubgraph S\nC`, /Missing “end”/],
		[`flowchart LR\n${fan} --> ${fan}`, /300 connectors/],
		[`${graph}\n%% icon A: snowfake`, /Unknown icon/],
		[`${graph}\n%% icon C: dbt`, /unknown node/],
		[`${graph}\n%% icon A: dbt\n%% icon A: snowflake`, /Multiple icons/],
		[`${graph}\n%% svg custom: ???`, /Invalid SVG/],
		[`${graph}\n%% svg custom: ${btoa("<html>oops</html>")}`, /Invalid SVG/],
		[`${graph}\n%% svg custom: ${btoa('<svg><use id="a" href="#a"/></svg>')}`, /SVG too complex/],
		[`${graph}\n%% ${"x".repeat(MAX_FLOW_SOURCE)}`, /1,000,000 characters/],
		[`${graph}\n%% ${"x".repeat(65_000)}`, /64,000 characters/],
	] as const)
		expect(() => readFlow(source)).toThrow(error);
	expect(() => addFlowSvg(graph, "A", "bad.svg", "<svg><path></svg>")).toThrow(/valid SVG/);
});

test("graph projection and replacement preserve unrelated drawings and refuse dangling attachments", () => {
	const base = readFlow("flowchart LR\nA[One] --> B[Two]\nC[Another diagram]");
	const [a, b, c, connector] = base.elements;
	if (!a || !b || !c || connector?.type !== "connector") throw new Error("Expected three nodes and a connector");
	const store = new Store();
	const note = createText(30, 30, "Private note", store.state.defaults);
	const asset = {
		id: "embedded",
		mime: "image/svg+xml",
		data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
		width: 10,
		height: 10,
	} as const;
	const embedded = createImage(asset, { x: 90, y: 90, w: 10, h: 10 }, store.state.defaults);
	embedded.data = { opalMermaid: "sequenceDiagram" };
	const scene = { ...base, elements: [...base.elements, note, embedded], assets: { embedded: asset } };
	const selected = writeFlow(scene, new Set([a.id, b.id]));
	expect(selected.source).toContain("One");
	expect(selected.source).not.toMatch(/Another diagram|Private note|sequenceDiagram/);
	expect(writeFlow(scene, all).source).not.toMatch(/Private note|sequenceDiagram|%% svg/);
	const incoming = readFlow("flowchart LR\nX[Revised] --> Y[Second]");
	const placed = placeFlow(scene, incoming, [100, 100], selected.graph).scene;
	expect(placed.elements.find((el) => el.id === c.id)).toBe(c);
	expect(placed.elements.find((el) => el.id === note.id)).toBe(note);
	expect(placed.elements.find((el) => el.id === embedded.id)).toBe(embedded);
	expect(placed.assets.embedded).toBe(asset);
	expect(placed.elements.map((el) => el.id)).not.toContain(a.id);

	const cross = { ...connector, id: "cross", end: { elementId: c.id, gap: 0 } };
	expect(() => placeFlow({ ...scene, elements: [...scene.elements, cross] }, incoming, [0, 0], selected.graph)).toThrow(
		/shares a frame or connector/,
	);
	const moved = { ...scene, elements: scene.elements.map((el) => (el === a ? { ...el, x: el.x + 10 } : el)) };
	expect(() => placeFlow(moved, incoming, [0, 0], selected.graph)).toThrow(/graph changed/);
	const link = {
		...scene,
		elements: scene.elements.map((el) => (el === a ? { ...el, data: { opalLink: "Notes/Path.md" } } : el)),
	};
	expect(() => placeFlow(link, incoming, [0, 0], writeFlow(link, new Set([a.id, b.id])).graph)).toThrow(
		/canvas-only data/,
	);
});

test("panel applies insert and explicit replace as separate undo steps and saves a portable .mmd", async () => {
	const window = new Window();
	const doc = window.document as unknown as Document;
	const panel = doc.createElement("section");
	doc.body.append(panel);
	const store = new Store(createScene());
	const history = new History(store);
	const fitted: string[][] = [];
	const editor = {
		store,
		readOnly: false,
		getScene: () => store.scene,
		viewCenter: () => [0, 0],
		transact: history.transact.bind(history),
		select: store.setSelection.bind(store),
		zoomToSelection: () => fitted.push([...store.state.selection]),
	} as unknown as Editor;
	const saved = Promise.withResolvers<{ name: string; blob: Blob }>();
	const host: CanvasHost = {
		source: "",
		path: "Projects/Pipeline.opalcanvas",
		onChange: () => {},
		listNotes: () => [],
		readNote: async () => "",
		openNote: () => {},
		saveExport: async (name, blob) => {
			saved.resolve({ name, blob });
		},
	};
	const find = (label: string) => [...panel.querySelectorAll("button")].find((button) => button.textContent === label)!;
	let dispose = () => {};
	const open = (source?: string) => {
		dispose = showFlow(panel, editor, host, () => dispose(), source);
	};
	try {
		open(chart);
		expect(panel.querySelector("textarea")?.value).toBe(chart);
		expect(find("Replace graph").hidden).toBe(true);
		find("Insert graph").click();
		const inserted = store.scene;
		expect(imageAssets(inserted).map(([name]) => name)).toEqual(["Transform", "Snowflake"]);
		expect(history.size).toBe(1);
		expect(fitted[0]).toEqual(inserted.elements.map((el) => el.id));
		open();
		expect(panel.querySelector("textarea")?.value).toContain("dbt models");
		find("From canvas").click();
		const source = panel.querySelector("textarea")!;
		source.value = source.value.replace("Transform", "Clean transforms");
		find("Download .mmd").click();
		const { name, blob } = await saved.promise;
		expect(name).toBe("Pipeline.mmd");
		expect(await blob.text()).toBe(source.value);
		expect(history.size).toBe(1);
		find("Replace graph").click();
		expect(imageAssets(store.scene).map(([name]) => name)).toContain("Clean transforms");
		expect(history.size).toBe(2);
		expect(history.undo()).toBe(true);
		expect(store.scene).toEqual(inserted);
		expect(history.undo()).toBe(true);
		expect(store.scene.elements).toEqual([]);
		open("flowchart LR\nA -->");
		find("Insert graph").click();
		expect(panel.querySelector("textarea")?.getAttribute("aria-invalid")).toBe("true");
		expect(panel.querySelector("[role=status]")?.textContent).toContain("Unsupported or incomplete");
		expect(store.scene.elements).toEqual([]);
		dispose();

		open();
		const files = panel.querySelectorAll<HTMLInputElement>("input[type=file]");
		const choose = async (control: HTMLInputElement, contents: string, name: string, message: string) => {
			const shown = Promise.withResolvers<void>();
			const status = panel.querySelector("[role=status]")!;
			const changed = new window.MutationObserver(() => {
				if (status.textContent?.includes(message)) shown.resolve();
			});
			changed.observe(status as unknown as Parameters<typeof changed.observe>[0], { childList: true });
			const file = new window.File([contents], name);
			Object.defineProperty(control, "files", { configurable: true, value: [file] });
			control.dispatchEvent(new window.Event("change") as unknown as Event);
			try {
				await shown.promise;
			} finally {
				changed.disconnect();
			}
		};
		await choose(files[0]!, "flowchart LR\nA[Extract] --> B[Build]", "Local.mmd", "Opened Local.mmd.");
		const customNode = panel.querySelector<HTMLInputElement>("input[type=text]")!;
		customNode.value = "B";
		await choose(files[1]!, art, "Warehouse.svg", "Attached Warehouse.svg to B.");
		expect(panel.querySelector("textarea")?.value).toContain("%% icon B: local:custom-warehouse");
		expect(store.scene.elements).toEqual([]);
		find("Insert graph").click();
		expect(imageAssets(store.scene).map(([name]) => name)).toEqual(["Build"]);
	} finally {
		dispose();
		await window.happyDOM.close();
	}
});
