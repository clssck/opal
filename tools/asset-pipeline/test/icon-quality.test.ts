import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { type ChunkIcon, type IconChunk, type PackIndex, type SearchRow, parseSanitizedSvg } from "@opal/canvas-assets";
import { CONCEPT_NAMES, DROPPED_ICONS } from "../src/curation";
import { DATA_ICONS } from "../src/data-pack/icons";
import { loadLocalJson, loadVendoredText } from "../src/fetch";
import { LOCAL_DATA, PACKS } from "../src/sources";
import { VENDOR_ICONS } from "../src/vendors/icons";
import { TRADEMARK_NOTICES } from "../src/trademarks";

const PACKS_DIR = join(import.meta.dir, "..", "..", "..", "assets", "packs");
const index = (await Bun.file(join(PACKS_DIR, "index.json")).json()) as PackIndex;
const rows = (await Bun.file(join(PACKS_DIR, index.search)).json()) as SearchRow[];
const licenses = await Bun.file(join(PACKS_DIR, "LICENSES.md")).text();
const known = new Set(rows.map((row) => row[0]));

interface Shipped {
	key: string;
	packId: string;
	icon: ChunkIcon;
}

const shipped: Shipped[] = (
	await Promise.all(
		index.packs.flatMap((pack) =>
			pack.chunks.map(async (chunk) => {
				const body = (await Bun.file(join(PACKS_DIR, chunk.file)).json()) as IconChunk;
				return Object.entries(body.icons).map(([key, icon]): Shipped => ({ key, packId: pack.id, icon }));
			}),
		),
	)
).flat();

const byKey = new Map(shipped.map((entry) => [entry.key, entry]));

describe("every shipped icon is self-contained SVG", () => {
	test("has a viewBox and no script, raster, foreignObject, event handler or external reference", () => {
		const unsafe =
			/<(?:script|image|foreignObject|iframe)\b|\son[a-z]+\s*=|(?:xlink:)?href\s*=\s*["'](?!#)|url\(\s*["']?(?!#)|https?:\/\/(?!www\.w3\.org\/)/i;
		const offenders = shipped
			.filter(({ icon }) => !icon.svg.startsWith("<svg") || !/viewBox="[^"]+"/.test(icon.svg) || unsafe.test(icon.svg))
			.map(({ key }) => key);
		expect(offenders).toEqual([]);
	});

	test("every icon of the data and vendors packs parses and carries a viewBox matching its size", () => {
		for (const { key, packId, icon } of shipped) {
			if (packId !== "data" && packId !== "vendors") continue;
			const root = parseSanitizedSvg(icon.svg);
			const box = (root.attrs.get("viewBox") ?? "").split(/[\s,]+/).map(Number);
			expect([key, box[2], box[3]]).toEqual([key, icon.w, icon.h]);
			expect(icon.w).toBeGreaterThan(0);
			expect(icon.h).toBeGreaterThan(0);
		}
	});
});

describe("theme tinting", () => {
	// The canvas, library tiles and exports recolour only what paints with `currentColor` (`tintSvg`), so which icons a theme
	// can change is exactly which shipped SVGs mention it: brand artwork must never.
	const CURRENT_COLOR = /currentcolor/i;

	test("brand artwork never paints with currentColor, so no theme can recolour it", () => {
		for (const { key, packId, icon } of shipped) {
			if (["vendors", "aws", "azure", "gcp", "k8s"].includes(packId) || (packId === "logos" && !icon.mono))
				expect([key, CURRENT_COLOR.test(icon.svg)]).toEqual([key, false]);
		}
	});

	test("single-tone glyphs and the data pack paint with currentColor, so they follow the theme", () => {
		for (const { key, packId, icon } of shipped) {
			if (icon.mono || packId === "data") expect([key, CURRENT_COLOR.test(icon.svg)]).toEqual([key, true]);
		}
	});
});

describe("licence and provenance", () => {
	test("every pack states licence, terms, source and attribution", () => {
		for (const pack of index.packs) {
			expect(pack.license.length).toBeGreaterThan(2);
			expect(pack.licenseUrl).toStartWith("https://");
			expect(pack.sourceUrl).toStartWith("https://");
			expect((pack.attribution ?? "").length).toBeGreaterThan(20);
		}
		expect(index.packs.map((p) => p.id)).toEqual(PACKS.map((p) => p.id));
	});

	test("an icon that carries its own terms states all four fields", () => {
		for (const { key, icon } of shipped) {
			if (!icon.source) continue;
			expect([key, icon.source.license.length > 0]).toEqual([key, true]);
			expect(icon.source.licenseUrl).toStartWith("https://");
			expect(icon.source.sourceUrl).toStartWith("https://");
			expect(icon.source.attribution.length).toBeGreaterThan(20);
		}
	});

	test("origin is official, community or generated; only the data pack is generated", () => {
		for (const { key, packId, icon } of shipped) {
			expect(["official", "community", "generated", undefined]).toContain(icon.origin);
			expect([key, icon.origin === "generated"]).toEqual([key, packId === "data"]);
		}
	});

	test("the vendors pack is exactly the vendored marks: pinned source, matching hash, own terms, listed in LICENSES.md", async () => {
		const pack = shipped.filter((entry) => entry.packId === "vendors");
		expect(pack.map((entry) => entry.key).sort()).toEqual(VENDOR_ICONS.map((icon) => `vendors:${icon.slug}`).sort());
		for (const vendor of VENDOR_ICONS) {
			const entry = byKey.get(`vendors:${vendor.slug}`);
			expect(entry?.icon.origin).toBe("official");
			expect(entry?.icon.source).toEqual(vendor.source);
			if (vendor.source.license === "Apache-2.0") {
				expect(vendor.source.sourceUrl).toMatch(/\/blob\/[0-9a-f]{40}\//);
				expect(vendor.source.licenseUrl).toMatch(/\/blob\/[0-9a-f]{40}\//);
			} else {
				// A vendor's own brand terms: the release archive the file was taken from is pinned by hash (and by commit when it lives in a repository).
				expect(vendor.source.attribution).toMatch(/archive sha256 [0-9a-f]{64}/);
				expect(vendor.source.attribution).toContain("unmodified");
			}
			await loadVendoredText(vendor.file, vendor.sha256);
			expect(licenses).toContain(`\`vendors:${vendor.slug}\``);
		}
	});

	test("trademark notices are in LICENSES.md and index.json", () => {
		expect(index.trademarks).toEqual([...TRADEMARK_NOTICES]);
		for (const notice of [
			"Tableau is a trademark of Salesforce, Inc.",
			"AIRBYTE and the Airbyte Logo are trademarks of Airbyte, Inc.",
			"Microsoft, Azure and Power BI are trademarks of the Microsoft group of companies.",
			"Postgres, PostgreSQL and the Slonik Logo are trademarks or registered trademarks of the PostgreSQL Community Association of Canada, and used with their permission.",
			"Snowflake® and the Snowflake logo are trademarks of Snowflake Inc.",
		]) {
			expect(licenses).toContain(notice);
			expect(TRADEMARK_NOTICES.some((line) => line.includes(notice))).toBe(true);
		}
	});

	test("every icon of the data pack is original generated artwork (the pack is MIT, drawn for Mewdraw)", () => {
		const data = shipped.filter((entry) => entry.packId === "data");
		expect(data.length).toBe(DATA_ICONS.length);
		for (const { icon } of data) expect(icon.origin).toBe("generated");
	});
});

describe("icons the upstream removed are not shipped", () => {
	test("nothing iconify marks hidden (Microsoft, Adobe, Amazon/AWS, dbt, Tableau...) is in the simple-icons pack", async () => {
		const set = await loadLocalJson<{ icons: Record<string, { hidden?: boolean }> }>(LOCAL_DATA.simpleIcons);
		const hidden = Object.entries(set.icons)
			.filter(([, icon]) => icon.hidden)
			.map(([id]) => `simple-icons:${id}`);
		expect(hidden.length).toBeGreaterThan(100);
		expect(hidden.filter((key) => known.has(key))).toEqual([]);
		for (const key of [
			"simple-icons:dbt",
			"simple-icons:tableau",
			"simple-icons:powerbi",
			"simple-icons:amazons3",
			"simple-icons:amazonredshift",
		]) {
			expect(hidden).toContain(key);
		}
		const dropped = Object.keys(DROPPED_ICONS).filter((key) => key.startsWith("simple-icons:")).length;
		const visible = Object.keys(set.icons).length - hidden.length - dropped;
		expect(index.packs.find((p) => p.id === "simple-icons")?.count).toBe(visible);
	});
});

describe("one icon per product", () => {
	test("no dropped duplicate is shipped, and each is replaced by a shipped winner", () => {
		for (const [dropped, winner] of Object.entries(DROPPED_ICONS)) {
			expect([dropped, known.has(dropped)]).toEqual([dropped, false]);
			expect([winner, known.has(winner)]).toEqual([winner, true]);
			expect([winner, winner in DROPPED_ICONS]).toEqual([winner, false]);
		}
	});

	test('winners carry the product name people type, not an "Icon" suffix', () => {
		for (const [key, name] of Object.entries(CONCEPT_NAMES))
			expect([key, byKey.get(key)?.icon.name]).toEqual([key, name]);
	});

	test("there is no variants file and no pack lists the same product twice under one name", async () => {
		expect(await Bun.file(join(PACKS_DIR, "variants.json")).exists()).toBe(false);
		for (const winner of new Set(Object.values(DROPPED_ICONS))) {
			const name = byKey.get(winner)?.icon.name;
			const sameName = shipped.filter(
				(entry) => entry.icon.name === name && entry.packId !== "lucide" && entry.key !== winner,
			);
			expect([winner, sameName.map((entry) => entry.key)]).toEqual([winner, []]);
		}
	});
});

/** Concepts with no usable official artwork: each has a purpose-made icon in the data pack, drawn in the pack's line style. */
const GENERATED_CONCEPTS = [
	"cdc",
	"api-gateway",
	"notebook",
	"feature-store",
	"vector-database",
	"data-lake",
	"lakehouse",
	"reverse-proxy",
	"alerting",
	"monitoring",
	"secrets",
	"data-lineage",
	"fivetran-connector",
	"delta-lake",
	"file-format",
	"masking-policy",
	"resource-monitor",
	"role",
	"account",
];

describe("concepts without official artwork get a generated icon", () => {
	test("every one is shipped in the data pack, marked generated, and in the search index", () => {
		for (const slug of GENERATED_CONCEPTS) {
			const entry = byKey.get(`data:${slug}`);
			expect([slug, entry?.packId, entry?.icon.origin]).toEqual([slug, "data", "generated"]);
			expect([slug, known.has(`data:${slug}`)]).toEqual([slug, true]);
		}
	});

	test("Fivetran and Delta Lake are original drawings, not vendored logos: their terms forbid redistributing or altering the mark", () => {
		expect(known.has("vendors:delta-lake")).toBe(false);
		expect(byKey.get("data:fivetran-connector")?.icon.name).toBe("Fivetran (connector)");
		expect(byKey.get("data:delta-lake")?.icon.source).toBeUndefined();
		expect(byKey.get("data:elt-connector")).toBeDefined();
	});

	test("the Iceberg emblem is a crop of the official logo and says so", () => {
		const iceberg = byKey.get("vendors:iceberg");
		expect(iceberg?.icon.source?.attribution).toContain("cropped");
		expect(Math.abs((iceberg?.icon.w ?? 0) - (iceberg?.icon.h ?? 0))).toBeLessThanOrEqual(2);
	});
});

describe("data pack icons share one weight, grid and baseline", () => {
	const lineIcons = shipped.filter((entry) => entry.packId === "data" && !entry.key.endsWith("-layer"));
	/** Pixels per grid unit; 8 resolves 0.125 of a unit, finer than the 0.3 tolerance below. */
	const SCALE = 8;

	function inkBox(svg: string): { x0: number; x1: number; y0: number; y1: number } {
		// `pixels` copies the whole buffer on every access: read it once.
		const { width, height, pixels } = new Resvg(svg, {
			font: { loadSystemFonts: false },
			fitTo: { mode: "width", value: 24 * SCALE },
		}).render();
		let x0 = width;
		let y0 = height;
		let x1 = -1;
		let y1 = -1;
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				if ((pixels[(y * width + x) * 4 + 3] ?? 0) <= 40) continue;
				x0 = Math.min(x0, x);
				x1 = Math.max(x1, x);
				y0 = Math.min(y0, y);
				y1 = Math.max(y1, y);
			}
		}
		return { x0: x0 / SCALE, x1: (x1 + 1) / SCALE, y0: y0 / SCALE, y1: (y1 + 1) / SCALE };
	}

	test("every line icon draws with the one 1.75 stroke", () => {
		expect(lineIcons.length).toBe(DATA_ICONS.length - 3);
		for (const { key, icon } of lineIcons) {
			const widths = new Set([...icon.svg.matchAll(/stroke-width="([^"]+)"/g)].map((m) => m[1]));
			expect([key, [...widths]]).toEqual([key, ["1.75"]]);
		}
	});

	test("ink is centred on (12, 12) and fills the same live area, so icons sit on one baseline and none looks bigger or bolder", () => {
		for (const { key, icon } of lineIcons) {
			const box = inkBox(icon.svg);
			const cx = (box.x0 + box.x1) / 2;
			const cy = (box.y0 + box.y1) / 2;
			const longest = Math.max(box.x1 - box.x0, box.y1 - box.y0);
			expect([key, Math.abs(cx - 12) <= 0.3]).toEqual([key, true]);
			expect([key, Math.abs(cy - 12) <= 0.3]).toEqual([key, true]);
			expect([key, longest >= 18.5 && longest <= 20.5]).toEqual([key, true]);
			expect([key, box.x0 >= 1.5 && box.x1 <= 22.5 && box.y0 >= 1.5 && box.y1 <= 22.5]).toEqual([key, true]);
		}
	});
});
