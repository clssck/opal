import { PACK_FILE_HASH_LENGTH } from "@opal/canvas-assets";
import { slugify } from "./text";
import type { BuiltIcon } from "./types";

/** `<stem>.<content hash>.json`: a changed file gets a new URL, so servers can cache every pack file forever. */
export function hashedFileName(stem: string, content: string): string {
	return `${stem}.${new Bun.CryptoHasher("sha256").update(content).digest("hex").slice(0, PACK_FILE_HASH_LENGTH)}.json`;
}

/** Chunks target 20-80 icons; groups above the cap are split evenly. */
const MAX_ICONS_PER_CHUNK = 80;
/** Uncategorized sets are cut into alphabetical runs of about this many icons. */
const ALPHABETICAL_RUN = 64;
/** Categories smaller than this are pooled together so a pack does not fan out into dozens of tiny requests. */
const MIN_CATEGORY_SIZE = 10;
/** A chunk must stay a quick download on 3G; groups are split further until they fit. */
export const MAX_CHUNK_GZIP_BYTES = 60 * 1024;

export interface PlannedChunk {
	id: string;
	category: string;
	icons: BuiltIcon[];
	/** Exact file content. */
	json: string;
	gzipBytes: number;
}

/** One line per icon keeps diffs reviewable and compresses as well as minified JSON. */
export function serializeChunk(icons: BuiltIcon[]): string {
	const lines = icons.map(({ key, name, svg, w, h, mono, origin, source }) => {
		const payload = { name, svg, w, h, mono, ...(origin ? { origin } : {}), ...(source ? { source } : {}) };
		return `${JSON.stringify(key)}:${JSON.stringify(payload)}`;
	});
	return `{"icons":{\n${lines.join(",\n")}\n}}\n`;
}

export function gzipSize(text: string): number {
	return Bun.gzipSync(Buffer.from(text), { level: 9 }).length;
}

const byName = (a: BuiltIcon, b: BuiltIcon): number =>
	a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "en") || a.key.localeCompare(b.key, "en");

/** Splits into the fewest equal-sized runs that respect `max`. */
function splitEvenly<T>(items: T[], max: number): T[][] {
	const parts = Math.ceil(items.length / max);
	const size = Math.ceil(items.length / parts);
	return Array.from({ length: parts }, (_, i) => items.slice(i * size, (i + 1) * size));
}

/** Halves a run until its gzip size fits the budget; a lone oversized icon is kept (and reported by the caller). */
function fitGzip(icons: BuiltIcon[]): BuiltIcon[][] {
	if (icons.length > 1 && gzipSize(serializeChunk(icons)) > MAX_CHUNK_GZIP_BYTES) {
		const mid = Math.ceil(icons.length / 2);
		return [...fitGzip(icons.slice(0, mid)), ...fitGzip(icons.slice(mid))];
	}
	return [icons];
}

interface Group {
	category: string;
	base: string;
	icons: BuiltIcon[];
}

function categoryGroups(icons: BuiltIcon[]): Group[] {
	const byCategory = new Map<string, BuiltIcon[]>();
	for (const icon of icons) {
		const category = icon.category as string;
		byCategory.set(category, [...(byCategory.get(category) ?? []), icon]);
	}
	const groups: Group[] = [...byCategory.entries()]
		.sort(([a], [b]) => a.localeCompare(b, "en"))
		.map(([category, members]) => ({ category, base: slugify(category), icons: members.sort(byName) }));

	// Small packs keep their categories visible; pooling only pays off when it saves requests in big ones.
	if (icons.length <= MAX_ICONS_PER_CHUNK) return groups;
	const small = groups.filter((g) => g.icons.length < MIN_CATEGORY_SIZE);
	if (small.length < 2) return groups;
	const pooled: Group = {
		category: "More categories",
		base: "more",
		icons: small
			.flatMap((g) => g.icons)
			.sort((a, b) => (a.category as string).localeCompare(b.category as string, "en") || byName(a, b)),
	};
	return [...groups.filter((g) => g.icons.length >= MIN_CATEGORY_SIZE), pooled].sort((a, b) =>
		a.category.localeCompare(b.category, "en"),
	);
}

function alphabeticalGroups(icons: BuiltIcon[]): Group[] {
	const sorted = [...icons].sort((a, b) => a.key.localeCompare(b.key, "en"));
	const abbreviation = (icon: BuiltIcon): string =>
		icon.key.slice(icon.key.indexOf(":") + 1, icon.key.indexOf(":") + 5);
	return splitEvenly(sorted, ALPHABETICAL_RUN).map((run, i) => ({
		category: `${abbreviation(run[0] as BuiltIcon)}\u2013${abbreviation(run[run.length - 1] as BuiltIcon)}`,
		base: `p${String(i + 1).padStart(2, "0")}`,
		icons: run,
	}));
}

/** Groups a pack's icons into chunk files: by category when the pack has them, alphabetically otherwise. */
export function planChunks(icons: BuiltIcon[]): PlannedChunk[] {
	const categorized = icons.every((icon) => icon.category !== null);
	const uncategorized = icons.every((icon) => icon.category === null);
	if (!categorized && !uncategorized) throw new Error("A pack must either categorize all of its icons or none");

	const groups = categorized ? categoryGroups(icons) : alphabeticalGroups(icons);
	const chunks: PlannedChunk[] = [];
	const usedIds = new Set<string>();

	for (const group of groups) {
		const parts = splitEvenly(group.icons, MAX_ICONS_PER_CHUNK).flatMap(fitGzip);
		parts.forEach((part, i) => {
			const id = parts.length === 1 ? group.base : `${group.base}-${i + 1}`;
			if (usedIds.has(id)) throw new Error(`Duplicate chunk id "${id}" (category "${group.category}")`);
			usedIds.add(id);
			const json = serializeChunk(part);
			chunks.push({ id, category: group.category, icons: part, json, gzipBytes: gzipSize(json) });
		});
	}
	return chunks;
}
