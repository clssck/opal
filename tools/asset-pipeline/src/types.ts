import type { IconOrigin, IconSource } from "@opal/canvas-assets";
import type { PackMeta } from "./sources";

/** An icon as extracted from a source, before optimization. */
export interface RawIcon {
	/** Unique within the pack; becomes the part after `<packId>:` in the key. */
	slug: string;
	/** Display name. */
	name: string;
	/** Extra search words (category words, synonyms, acronyms, upstream aliases). Name words are added at search time. */
	tags: string[];
	/** Grouping for chunking; null for sets with no categories (they are bucketed alphabetically). */
	category: string | null;
	svg: string;
	/** Defaults to `official`. */
	origin?: IconOrigin;
	/** Set only when the icon's terms differ from its pack's. */
	source?: IconSource;
}

/**
 * How a pack's colors are treated:
 * - never: keep original colors (official cloud icons, k8s)
 * - auto: convert to currentColor only icons that are single-tone black/white/grey
 * - always: the whole set is single-tone by design (simple-icons, lucide)
 */
export type MonoPolicy = "never" | "auto" | "always";

export interface PackSource {
	meta: PackMeta;
	mono: MonoPolicy;
	load(): Promise<RawIcon[]>;
}

/** An optimized icon ready to be written into a chunk. */
export interface BuiltIcon {
	key: string;
	name: string;
	tags: string[];
	category: string | null;
	svg: string;
	w: number;
	h: number;
	mono: boolean;
	origin?: IconOrigin;
	source?: IconSource;
}
