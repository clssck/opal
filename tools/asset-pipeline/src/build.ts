/**
 * Regenerates `assets/packs/` (repo root) from the pinned upstream sources.
 *
 *   bun run --cwd tools/asset-pipeline build
 *
 * Sources come from `.cache/asset-sources/` when present and hash-valid, otherwise from the network.
 * Output is deterministic (stable ordering, no timestamps), so a clean rebuild produces a clean git diff.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type ChunkInfo, type PackIndex, type PackInfo, type SearchRow, idPrefixFor } from "@opal/canvas-assets";
import { loadData } from "./adapters/data";
import { loadAws, loadAzure, loadGcp, loadKubernetes } from "./adapters/clouds";
import { loadLogos, loadLucide, loadSimpleIcons } from "./adapters/iconify";
import { loadVendors } from "./adapters/vendors";
import { applyAliases } from "./aliases";
import { MAX_CHUNK_GZIP_BYTES, type PlannedChunk, gzipSize, hashedFileName, planChunks } from "./chunk";
import { buildSuccessors } from "./data-pack/successors";
import { REPO_ROOT, resetDirectory } from "./fetch";
import { normalizeIcon } from "./normalize";
import { PACKS, type PackMeta } from "./sources";
import { STOP_WORDS, words } from "./text";
import { CONCEPT_NAMES, DROPPED_ICONS } from "./curation";
import { TRADEMARK_NOTICES } from "./trademarks";
import type { BuiltIcon, MonoPolicy, PackSource, RawIcon } from "./types";

const OUTPUT_DIR = join(REPO_ROOT, "assets", "packs");
/** Anything larger is embedded raster data or traced artwork, not an icon; it would dominate its chunk. */
const MAX_ICON_BYTES = 60_000;

function meta(id: string): PackMeta {
	const found = PACKS.find((p) => p.id === id);
	if (!found) throw new Error(`Pack "${id}" is not declared in src/sources.ts`);
	return found;
}

/** Order here is the pack priority in index.json and in search tie-breaking. */
const SOURCES: PackSource[] = [
	{ meta: meta("data"), mono: "never", load: loadData },
	{ meta: meta("vendors"), mono: "never", load: loadVendors },
	{ meta: meta("aws"), mono: "never", load: loadAws },
	{ meta: meta("azure"), mono: "never", load: loadAzure },
	{ meta: meta("gcp"), mono: "never", load: loadGcp },
	{ meta: meta("k8s"), mono: "never", load: loadKubernetes },
	{ meta: meta("logos"), mono: "auto", load: loadLogos },
	{ meta: meta("simple-icons"), mono: "always", load: loadSimpleIcons },
	{ meta: meta("lucide"), mono: "always", load: loadLucide },
];

interface BuiltPack {
	meta: PackMeta;
	icons: BuiltIcon[];
	chunks: PlannedChunk[];
	skipped: string[];
	/** Keys left out on purpose (see curation.ts). */
	dropped: string[];
}

/** Tag words that add search value: lowercase, deduped, minus stop words and words the name or key already carry. */
function tagString(icon: BuiltIcon): string {
	const seen = new Set<string>([...words(icon.name), ...words(icon.key.slice(icon.key.indexOf(":") + 1))]);
	const out: string[] = [];
	for (const word of icon.tags.flatMap(words)) {
		if (STOP_WORDS.has(word) || seen.has(word)) continue;
		seen.add(word);
		out.push(word);
	}
	return out.join(" ");
}

function buildIcons(source: PackSource, raw: RawIcon[]): { icons: BuiltIcon[]; skipped: string[]; dropped: string[] } {
	const icons: BuiltIcon[] = [];
	const skipped: string[] = [];
	const dropped: string[] = [];
	const slugs = new Set<string>();
	const policy: MonoPolicy = source.mono;

	for (const [i, icon] of raw.entries()) {
		if (slugs.has(icon.slug))
			throw new Error(`${source.meta.id}: duplicate slug "${icon.slug}"; the adapter must dedupe`);
		slugs.add(icon.slug);
		const key = `${source.meta.id}:${icon.slug}`;
		if (key in DROPPED_ICONS) {
			dropped.push(key);
			continue;
		}
		try {
			const normalized = normalizeIcon(icon.svg, key, policy);
			if (normalized.svg.length > MAX_ICON_BYTES) {
				skipped.push(`${key} (${normalized.svg.length} bytes after optimization)`);
				continue;
			}
			icons.push({
				key,
				name: CONCEPT_NAMES[key] ?? icon.name,
				tags: icon.tags,
				category: icon.category,
				...normalized,
				...(icon.origin ? { origin: icon.origin } : {}),
				...(icon.source ? { source: icon.source } : {}),
			});
		} catch (error) {
			skipped.push(`${key} (${(error as Error).message})`);
		}
		if ((i + 1) % 500 === 0) console.log(`  ${source.meta.id}: ${i + 1}/${raw.length}`);
	}
	return { icons, skipped, dropped };
}

async function buildPack(source: PackSource): Promise<BuiltPack> {
	console.log(`${source.meta.id}: loading`);
	const raw = await source.load();
	console.log(`${source.meta.id}: normalizing ${raw.length} icons`);
	const { icons, skipped, dropped } = buildIcons(source, raw);
	return { meta: source.meta, icons, chunks: planChunks(icons), skipped, dropped };
}

function licensesMarkdown(packs: BuiltPack[]): string {
	const sections = packs.map(({ meta: m, icons }) => {
		const perIcon = icons.flatMap(({ key, name, source }) =>
			source ? [`- \`${key}\` (${name}): ${source.license}; source ${source.sourceUrl}; ${source.attribution}`] : [],
		);
		return [
			`## ${m.name} (\`${m.id}\`, ${icons.length} icons)`,
			"",
			`- License: ${m.license}`,
			`- License / terms: ${m.licenseUrl}`,
			`- Source: ${m.sourceUrl}`,
			...(m.attribution ? [`- Attribution: ${m.attribution}`] : []),
			...(perIcon.length > 0 ? ["", "Terms per icon:", "", ...perIcon] : []),
		].join("\n");
	});
	return `# Icon pack licenses\n\nGenerated by tools/asset-pipeline. Do not edit.\n\n## Trademark notices\n\n${TRADEMARK_NOTICES.map((notice) => `- ${notice}`).join("\n")}\n\n${sections.join("\n\n")}\n`;
}

const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;

async function main(): Promise<void> {
	const packs: BuiltPack[] = [];
	for (const source of SOURCES) packs.push(await buildPack(source));

	const built = new Set(packs.flatMap((p) => p.icons.map((i) => i.key)));
	const dropped = new Set(packs.flatMap((p) => p.dropped));
	for (const [key, winner] of Object.entries(DROPPED_ICONS)) {
		if (!dropped.has(key))
			throw new Error(`curation.ts drops ${key}, which no pack provides any more; remove the entry`);
		if (!built.has(winner)) throw new Error(`curation.ts drops ${key} in favour of ${winner}, which is not built`);
	}

	// Id prefixes are hashes of the key; a collision would let two inline icons clobber each other's gradients.
	const prefixes = new Map<string, string>();
	for (const { icons } of packs) {
		for (const { key } of icons) {
			const prefix = idPrefixFor(key);
			const clash = prefixes.get(prefix);
			if (clash) throw new Error(`id prefix collision between ${clash} and ${key}`);
			prefixes.set(prefix, key);
		}
	}

	const chunkFiles = new Map(
		packs.flatMap(({ meta: m, chunks }) =>
			chunks.map((c) => [`${m.id}/${c.id}`, `${m.id}/${hashedFileName(c.id, c.json)}`] as const),
		),
	);
	const fileOf = (packId: string, chunkId: string): string => {
		const file = chunkFiles.get(`${packId}/${chunkId}`);
		if (file === undefined) throw new Error(`no file planned for chunk ${packId}/${chunkId}`);
		return file;
	};

	const rows: SearchRow[] = applyAliases(
		packs.flatMap(({ meta: m, chunks }) =>
			chunks.flatMap((c) => c.icons.map((icon): SearchRow => [icon.key, icon.name, tagString(icon), m.id, c.id])),
		),
	);
	const known = new Set(rows.map((row) => row[0]));
	const successorsJson = `${JSON.stringify(buildSuccessors(known), null, 1)}\n`;
	const searchJson = `[\n${rows.map((row) => JSON.stringify(row)).join(",\n")}\n]\n`;

	const index: PackIndex = {
		version: 2,
		search: hashedFileName("search", searchJson),
		trademarks: [...TRADEMARK_NOTICES],
		packs: packs.map(({ meta: m, icons, chunks }): PackInfo => ({
			id: m.id,
			name: m.name,
			license: m.license,
			licenseUrl: m.licenseUrl,
			sourceUrl: m.sourceUrl,
			...(m.attribution ? { attribution: m.attribution } : {}),
			count: icons.length,
			chunks: chunks.map((c): ChunkInfo => ({
				id: c.id,
				file: fileOf(m.id, c.id),
				category: c.category,
				count: c.icons.length,
			})),
		})),
		replaced: Object.fromEntries(Object.entries(DROPPED_ICONS).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
	};
	const indexJson = `${JSON.stringify(index, null, 2)}\n`;

	await resetDirectory(OUTPUT_DIR);
	for (const { meta: m, chunks } of packs) {
		await mkdir(join(OUTPUT_DIR, m.id), { recursive: true });
		for (const chunk of chunks) await Bun.write(join(OUTPUT_DIR, fileOf(m.id, chunk.id)), chunk.json);
	}
	await Bun.write(join(OUTPUT_DIR, "index.json"), indexJson);
	await Bun.write(join(OUTPUT_DIR, index.search), searchJson);
	await Bun.write(join(OUTPUT_DIR, "LICENSES.md"), licensesMarkdown(packs));
	await Bun.write(join(OUTPUT_DIR, "data", "successors.json"), successorsJson);

	// Report
	let totalRaw = 0;
	let totalGzip = 0;
	console.log("\npack            icons chunks  max chunk gzip   total raw  total gzip");
	for (const { meta: m, icons, chunks, skipped } of packs) {
		const raw = chunks.reduce((sum, c) => sum + Buffer.byteLength(c.json), 0);
		const gz = chunks.reduce((sum, c) => sum + c.gzipBytes, 0);
		totalRaw += raw;
		totalGzip += gz;
		const maxGzip = Math.max(...chunks.map((c) => c.gzipBytes));
		const flag = maxGzip > MAX_CHUNK_GZIP_BYTES ? " (OVER BUDGET: single large icon)" : "";
		console.log(
			`${m.id.padEnd(15)} ${String(icons.length).padStart(5)} ${String(chunks.length).padStart(6)} ${kb(maxGzip).padStart(14)} ${kb(raw).padStart(11)} ${kb(gz).padStart(11)}${flag}`,
		);
		for (const entry of skipped) console.log(`  skipped ${entry}`);
	}
	const searchRaw = Buffer.byteLength(searchJson);
	const searchGzip = gzipSize(searchJson);
	console.log(`${index.search}: ${kb(searchRaw)} raw, ${kb(searchGzip)} gzip (${rows.length} rows)`);
	console.log(`index.json:  ${kb(Buffer.byteLength(indexJson))} raw, ${kb(gzipSize(indexJson))} gzip`);
	console.log(`chunks total: ${kb(totalRaw)} raw, ${kb(totalGzip)} gzip`);
	console.log(`all output:   ${kb(totalRaw + searchRaw + Buffer.byteLength(indexJson))} raw`);
}

await main();
