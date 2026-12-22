import type { ChunkIcon, IconChunk, PackIndex, PackInfo, SearchRow, XmlElement } from "@opal/canvas-assets";
import { normalizeUserSvg, parseSanitizedSvg, sanitizeSvg, serializeSvg } from "@opal/canvas-assets/svg";
import { createScene } from "@opal/canvas-model";
import { deflateSync } from "fflate";
import { validateScene } from "../src/file";

const root = new URL("../../../../assets/packs/", import.meta.url);
const index: PackIndex = await Bun.file(new URL("index.json", root)).json();
const rows: SearchRow[] = await Bun.file(new URL(index.search, root)).json();
const martUrl = "https://github.com/clssck/opal/blob/main/packages/canvas/ui/src/mart.svg";
const mart: ChunkIcon = {
	...normalizeUserSvg(await Bun.file(new URL("../src/mart.svg", import.meta.url)).text()),
	name: "Data Mart",
	source: {
		license: "Original Opal artwork",
		licenseUrl: martUrl,
		sourceUrl: martUrl,
		attribution: "Data Mart, original artwork by Opal contributors.",
	},
};
rows.push(["data:mart", mart.name, "mart analytics business reporting dimensional cube dbt", "data", "local"]);

const pending = new Map(rows.map((row) => [row[0], row]));
if (pending.size !== rows.length) throw new Error("Duplicate icon key in search index");
const packs: Omit<PackInfo, "count" | "chunks">[] = [];
const credits: [string, NonNullable<ChunkIcon["source"]>][] = [];
const archive: Record<string, string> = {};
const probe = createScene();

function compress(value: unknown): string {
	const bytes = deflateSync(Buffer.from(JSON.stringify(value)));
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

// A <use> whose fragment doesn't exist paints nothing in SVG, but cannot be
// carried in a portable scene. Prune only stylesheet-free leaves that define
// no ID; the portable codec still validates the resulting artwork.
function pruneDanglingUses(svg: string): string {
	if (!svg.includes("<use")) return svg;
	const root = parseSanitizedSvg(svg);
	const ids = new Set<string>();
	const uses: { parent: XmlElement; index: number; target: string }[] = [];
	let styled = false;
	function visit(node: XmlElement) {
		const id = node.attrs.get("id");
		if (id) ids.add(id);
		if (node.name === "style") styled = true;
		for (let i = 0; i < node.children.length; i++) {
			const child = node.children[i]!;
			if (child.type !== "element") continue;
			if (child.name === "use" && !child.attrs.has("id") && !child.children.length) {
				const href = child.attrs.get("href") ?? child.attrs.get("xlink:href");
				if (href?.startsWith("#")) uses.push({ parent: node, index: i, target: href.slice(1) });
			}
			visit(child);
		}
	}
	visit(root);

	const dangling = uses.filter(({ target }) => !ids.has(target));
	if (styled || !dangling.length || serializeSvg(root) !== svg) return svg;
	for (const { parent, index } of dangling.reverse()) parent.children.splice(index, 1);
	return sanitizeSvg(serializeSvg(root));
}

function addChunk(pack: PackInfo, chunkId: string, icons: IconChunk["icons"]) {
	const chunkKey = `${pack.id}:${chunkId}`;
	if (archive[chunkKey]) throw new Error(`Duplicate icon chunk: ${chunkKey}`);
	const payload: Record<string, Pick<ChunkIcon, "svg" | "w" | "h" | "source">> = {};
	for (const [key, icon] of Object.entries(icons)) {
		const row = pending.get(key);
		if (!row || row[3] !== pack.id || row[4] !== chunkId || !key.startsWith(`${pack.id}:`)) {
			throw new Error(`Missing, duplicate or misplaced icon: ${key} in ${chunkKey}`);
		}
		pending.delete(key);
		if (!icon.name || !(icon.w > 0 && icon.h > 0)) throw new Error(`Invalid icon: ${key}`);
		const terms = icon.source ?? pack;
		if (
			!terms.license ||
			!terms.attribution ||
			!terms.licenseUrl.startsWith("https://") ||
			!terms.sourceUrl.startsWith("https://")
		) {
			throw new Error(`Invalid attribution: ${key}`);
		}
		const { w, h, source } = icon;
		const svg = pruneDanglingUses(icon.svg);
		probe.assets = {
			[key]: {
				id: key,
				mime: "image/svg+xml",
				data: svg,
				width: w,
				height: h,
				source: { iconKey: key, packId: pack.id, license: terms.license },
			},
		};
		try {
			validateScene(probe);
		} catch (cause) {
			throw new Error(`Icon must be valid in a portable canvas: ${key}`, { cause });
		}
		if (pack.id === "logos") row[1] = icon.name.replace(/ Icon$/, "");
		if (source) credits.push([row[1], source]);
		payload[key] = { svg, w, h, source };
	}
	archive[chunkKey] = compress(payload);
}

for (const pack of index.packs) {
	const { chunks, count, ...info } = pack;
	if (!info.license || !info.attribution) throw new Error(`Missing pack attribution: ${info.id}`);
	packs.push(info);
	let total = 0;
	for (const chunk of chunks) {
		const { icons }: IconChunk = await Bun.file(new URL(chunk.file, root)).json();
		const size = Object.keys(icons).length;
		if (size !== chunk.count) throw new Error(`Incorrect icon count: ${chunk.file}`);
		total += size;
		addChunk(pack, chunk.id, icons);
	}
	if (!total || total !== count) throw new Error(`Incorrect icon count: ${info.id}`);
	if (info.id === "data") addChunk(pack, "local", { "data:mart": mart });
}
if (pending.size) throw new Error(`Missing icon: ${pending.keys().next().value}`);

// Keep the two largest packs separate so Obsidian can ship them in styles.css.
const brands: Record<string, string> = {};
const brandHashes: Record<string, string> = {};
for (const [key, data] of Object.entries(archive)) {
	if (!key.startsWith("logos:") && !key.startsWith("simple-icons:")) continue;
	brands[key] = data;
	brandHashes[key] = new Bun.CryptoHasher("sha256").update(data).digest("hex");
	delete archive[key];
}

const moduleText = `// Generated by bun run generate:icons from assets/packs and src/mart.svg. Do not edit by hand.
import type { ChunkIcon, PackInfo } from "@opal/canvas-assets";

export const packs: readonly Omit<PackInfo, "count" | "chunks">[] = ${JSON.stringify(packs)};
export const trademarks: readonly string[] = ${JSON.stringify(index.trademarks ?? [])};
export const credits: readonly [name: string, terms: NonNullable<ChunkIcon["source"]>][] = ${JSON.stringify(credits)};
export const search: string = ${JSON.stringify(compress(rows))};
export const chunks: Readonly<Record<string, string>> = ${JSON.stringify(archive, null, "\t")};
export const brands: Readonly<Record<string, string>> = ${JSON.stringify(brands, null, "\t")};
export const brandHashes: Readonly<Record<string, string>> = ${JSON.stringify(brandHashes, null, "\t")};
`;
await Bun.write(new URL("../src/icons.generated.ts", import.meta.url), moduleText);
const chunkCount = Object.keys(archive).length + Object.keys(brands).length;
console.log(`Bundled ${rows.length} icons in ${chunkCount} chunks across ${packs.length} packs.`);
