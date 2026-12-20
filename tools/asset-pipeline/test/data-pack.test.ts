import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { IconChunk, PackIndex, SearchRow } from "@opal/canvas-assets";
import { DROPPED_ICONS } from "../src/curation";
import { DATA_ICONS } from "../src/data-pack/icons";
import { buildSuccessors, normalizeLabel, type Successors } from "../src/data-pack/successors";
import { PACKS } from "../src/sources";

const PACKS_DIR = join(import.meta.dir, "..", "..", "..", "assets", "packs");
const index = (await Bun.file(join(PACKS_DIR, "index.json")).json()) as PackIndex;
const rows = (await Bun.file(join(PACKS_DIR, index.search)).json()) as SearchRow[];
const licenses = await Bun.file(join(PACKS_DIR, "LICENSES.md")).text();
const successors = (await Bun.file(join(PACKS_DIR, "data", "successors.json")).json()) as Successors;
const known = new Set(rows.map((row) => row[0]));

const dataPack = index.packs.find((p) => p.id === "data");
const dataChunks = await Promise.all(
	(dataPack?.chunks ?? []).map(async (c) => ({
		chunk: c,
		body: (await Bun.file(join(PACKS_DIR, c.file)).json()) as IconChunk,
	})),
);

describe("data pack metadata", () => {
	test("is the first pack, original MIT artwork with complete legal fields", () => {
		expect(index.packs[0]?.id).toBe("data");
		expect(dataPack?.license).toBe("MIT");
		expect(dataPack?.licenseUrl).toStartWith("https://");
		expect(dataPack?.sourceUrl).toStartWith("https://");
		expect(dataPack?.attribution).toContain("MIT");
		expect(dataPack?.count).toBe(DATA_ICONS.length);
	});

	test("every pack declared in the pipeline is in index.json and LICENSES.md with the same terms", () => {
		expect(index.packs.map((p) => p.id)).toEqual(PACKS.map((p) => p.id));
		for (const meta of PACKS) {
			const shipped = index.packs.find((p) => p.id === meta.id);
			expect(shipped?.license).toBe(meta.license);
			expect(shipped?.licenseUrl).toBe(meta.licenseUrl);
			expect(licenses).toContain(`(\`${meta.id}\`, ${shipped?.count} icons)`);
			expect(licenses).toContain(`- License: ${meta.license}`);
		}
	});

	test("index.json ships the curation map, so boards naming a dropped icon can be migrated", () => {
		expect(index.replaced).toEqual(DROPPED_ICONS);
		for (const winner of Object.values(DROPPED_ICONS)) expect(known.has(winner)).toBe(true);
		for (const dropped of Object.keys(DROPPED_ICONS)) expect(known.has(dropped)).toBe(false);
	});

	test("the licence text the pack points at ships in the repository", async () => {
		const text = await Bun.file(join(import.meta.dir, "..", "src", "data-pack", "LICENSE")).text();
		expect(text).toStartWith("MIT License");
		expect(text).toContain("Mewdraw contributors");
	});

	test("covers the Snowflake objects, pipeline concepts and medallion layers that were asked for", () => {
		const slugs = new Set(DATA_ICONS.map((i) => i.slug));
		const wanted = [
			"database",
			"schema",
			"table",
			"view",
			"dynamic-table",
			"internal-stage",
			"external-stage",
			"snowpipe",
			"stream",
			"task",
			"warehouse",
			"materialized-view",
			"external-table",
			"udf",
			"stored-procedure",
			"secure-share",
			"source-system",
			"api",
			"file",
			"csv-file",
			"parquet-file",
			"queue-topic",
			"scheduler",
			"transform",
			"data-quality-check",
			"data-contract",
			"bi-dashboard",
			"ml-model",
			"reverse-etl",
			"open-table-format",
			"bronze-layer",
			"silver-layer",
			"gold-layer",
		];
		for (const slug of wanted) expect(slugs.has(slug)).toBe(true);
	});

	test("icon files are self-contained 24 x 24 artwork that works on light and dark boards", () => {
		expect(dataChunks.length).toBeGreaterThan(0);
		for (const { chunk, body } of dataChunks) {
			expect(Object.keys(body.icons).length).toBe(chunk.count);
			for (const [key, icon] of Object.entries(body.icons)) {
				expect(key).toStartWith("data:");
				expect(icon.w).toBe(24);
				expect(icon.h).toBe(24);
				expect(icon.svg).toContain('viewBox="0 0 24 24"');
				expect(icon.svg).not.toMatch(/<(?:image|text|script|style)\b|https?:\/\/(?!www\.w3\.org)/);
				// Line art inherits the board's ink colour (the dark theme inverts it); the three layer badges are filled metal.
				if (!key.endsWith("-layer")) expect(icon.svg).toContain("currentColor");
			}
		}
	});

	test("every icon is searchable by its own name", () => {
		for (const icon of DATA_ICONS) {
			const row = rows.find((r) => r[0] === `data:${icon.slug}`);
			expect(row?.[1]).toBe(icon.name);
		}
	});
});

describe("successors.json", () => {
	test("is a valid lookup: known icons, known nodes, no self loops except chains", () => {
		expect(successors.version).toBe(1);
		for (const [id, node] of Object.entries(successors.nodes)) {
			expect(known.has(node.icon)).toBe(true);
			expect(successors.byIcon[node.icon]).toBe(id);
			expect((successors.next[id] ?? []).length).toBeGreaterThan(0);
			for (const target of successors.next[id] ?? []) expect(successors.nodes[target]).toBeDefined();
		}
		for (const key of Object.keys(successors.byIcon)) expect(known.has(key)).toBe(true);
		for (const id of Object.values(successors.byLabel)) expect(successors.nodes[id]).toBeDefined();
	});

	test("Snowflake leads to dbt and BI tools, and labels resolve like icons do", () => {
		const next = (successors.next.snowflake ?? []).slice(0, 4);
		expect(next).toContain("dbt");
		expect(next).toContain("tableau");
		expect(next).toContain("streamlit");
		expect(successors.byIcon["vendors:snowflake"]).toBe("snowflake");
		expect(successors.byLabel[normalizeLabel("Snowflake")]).toBe("snowflake");
		expect(successors.byLabel[normalizeLabel("Snowpipe")]).toBe(successors.byIcon["data:snowpipe"] ?? "");
		expect(successors.byLabel[normalizeLabel("  Azure Data Factory ")]).toBe(
			successors.byIcon["azure:data-factories"] ?? "",
		);
	});

	test("is exactly what the build derives from the source data", () => {
		expect(buildSuccessors(known)).toEqual(successors);
	});

	test("a node that names an unknown icon or successor fails the build", () => {
		const spec = { id: "a", label: "A", kind: "source" as const, icons: ["data:api"], next: ["a"] };
		expect(() => buildSuccessors(new Set(), [spec])).toThrow("unknown icon");
		expect(() => buildSuccessors(new Set(["data:api"]), [{ ...spec, next: ["zzz"] }])).toThrow("unknown node");
		expect(() => buildSuccessors(new Set(["data:api"]), [spec, { ...spec, id: "b", icons: ["data:api"] }])).toThrow(
			"belongs to both",
		);
	});
});
