import { LOCAL_DATA } from "../sources";
import { loadLocalJson } from "../fetch";
import { lookup, titleFromSlug, words } from "../text";
import type { RawIcon } from "../types";

interface IconifySet {
	/** `hidden` marks icons the upstream project has since removed (often at a brand owner's request); iconify keeps them for old links. */
	icons: Record<string, { body: string; width?: number; height?: number; hidden?: boolean }>;
	/** Alias entries that only rename a parent (no transform) are search synonyms. */
	aliases?: Record<string, { parent: string; rotate?: number; hFlip?: boolean; vFlip?: boolean }>;
	width?: number;
	height?: number;
}

const SVG_OPEN = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
/** Search words kept per Lucide icon. */
const LUCIDE_MAX_TAG_WORDS = 6;

function wrap(set: IconifySet, id: string): string {
	const icon = set.icons[id] as IconifySet["icons"][string];
	const w = icon.width ?? set.width ?? 16;
	const h = icon.height ?? set.height ?? 16;
	return `<svg ${SVG_OPEN} viewBox="0 0 ${w} ${h}">${icon.body}</svg>`;
}

/** parent id -> ids of plain aliases, e.g. simple-icons "amazonaws" -> parent "amazonwebservices". */
function aliasIdsByParent(set: IconifySet): Map<string, string[]> {
	const byParent = new Map<string, string[]>();
	for (const [alias, def] of Object.entries(set.aliases ?? {})) {
		if (def.rotate || def.hFlip || def.vFlip) continue;
		byParent.set(def.parent, [...(byParent.get(def.parent) ?? []), alias]);
	}
	return byParent;
}

/** Collects every string/title found in simple-icons' nested `aliases` object (aka, old, dup, loc). */
function collectAliasNames(value: unknown, out: string[] = []): string[] {
	if (typeof value === "string") out.push(value);
	else if (Array.isArray(value)) for (const item of value) collectAliasNames(item, out);
	else if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		// Objects like {title, hex, loc}: only the title is a name; plain maps like {loc: {"en-US": "x"}} are all names.
		if (typeof record.title === "string") out.push(record.title);
		else for (const item of Object.values(record)) collectAliasNames(item, out);
	}
	return out;
}

/** Colored brand logos. No categories upstream, so the pack is chunked alphabetically. */
export async function loadLogos(): Promise<RawIcon[]> {
	const set = await loadLocalJson<IconifySet>(LOCAL_DATA.logos);
	const aliases = aliasIdsByParent(set);
	return Object.keys(set.icons)
		.sort()
		.map((id) => ({
			slug: id,
			name: titleFromSlug(id),
			tags: (aliases.get(id) ?? []).flatMap(words),
			category: null,
			svg: wrap(set, id),
		}));
}

interface SimpleIconsEntry {
	title: string;
	slug?: string;
	aliases?: unknown;
}

/** Monochrome brand marks. Titles and aliases come from simple-icons' own data file, since iconify only has slugs. */
export async function loadSimpleIcons(): Promise<RawIcon[]> {
	const set = await loadLocalJson<IconifySet>(LOCAL_DATA.simpleIcons);
	const data = await loadLocalJson<SimpleIconsEntry[]>(LOCAL_DATA.simpleIconsData);
	// Entries without an explicit slug derive it from the title, per simple-icons' naming rules.
	const bySlug: Record<string, SimpleIconsEntry> = {};
	for (const entry of data) bySlug[entry.slug ?? entry.title.toLowerCase().replace(/[^a-z0-9]/g, "")] = entry;
	const aliases = aliasIdsByParent(set);

	// Never ship what Simple Icons removed: Microsoft, Adobe, Amazon/AWS and others withdrew or denied permission.
	return Object.keys(set.icons)
		.filter((id) => !set.icons[id]?.hidden)
		.sort()
		.map((id) => {
			const entry = lookup(bySlug, id);
			return {
				slug: id,
				name: entry?.title ?? titleFromSlug(id),
				tags: [...collectAliasNames(entry?.aliases), ...(aliases.get(id) ?? [])].flatMap(words),
				category: null,
				svg: wrap(set, id),
			};
		});
}

/** Generic UI icons. Search keywords come from lucide-static's tags.json. */
export async function loadLucide(): Promise<RawIcon[]> {
	const set = await loadLocalJson<IconifySet>(LOCAL_DATA.lucide);
	const keywords = await loadLocalJson<Record<string, string[]>>(LOCAL_DATA.lucideTags);
	const aliases = aliasIdsByParent(set);

	return Object.keys(set.icons)
		.sort()
		.map((id) => ({
			slug: id,
			name: titleFromSlug(id),
			// Lucide ships ~15 keywords per icon; the first few carry the meaning and the rest would double search.json.
			tags: [...new Set([...(lookup(keywords, id) ?? []), ...(aliases.get(id) ?? [])].flatMap(words))].slice(
				0,
				LUCIDE_MAX_TAG_WORDS,
			),
			category: null,
			svg: wrap(set, id),
		}));
}
