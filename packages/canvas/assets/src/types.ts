/** One lazily-fetched file of icons inside a pack, grouped by category. */
export interface ChunkInfo {
  id: string;
  /** Path relative to the packs root, named after its content (`aws/compute.3fa9c01b22.json`), so it never changes. */
  file: string;
  category: string;
  count: number;
}

/** A downloadable icon set with the legal metadata needed to show attribution. */
export interface PackInfo {
  id: string;
  name: string;
  /** SPDX id when one exists, otherwise a short description of the terms. */
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  attribution?: string;
  count: number;
  chunks: ChunkInfo[];
}

/** `assets/packs/index.json`: the one pack file that is revalidated, because it names all the others. */
export interface PackIndex {
  version: 2;
  /** The search rows file (`search.<hash>.json`), relative to the packs root. */
  search: string;
  packs: PackInfo[];
  /** Trademark notices of the brands whose marks the packs carry, shown next to the licences. */
  trademarks?: string[];
  /**
   * Icon keys the packs no longer carry, each mapped to the built icon that replaces it (`logos:dbt` ->
   * `logos:dbt-icon`). Boards made before a key was dropped still name it in `Asset.source.iconKey`.
   */
  replaced?: Record<string, string>;
}

/** `[key, name, tags joined by space, packId, chunkId]` row of the file `PackIndex.search` names. */
export type SearchRow = [key: string, name: string, tags: string, packId: string, chunkId: string];

/** Where an icon's artwork comes from; absent means `official`. */
export type IconOrigin = 'official' | 'community' | 'generated';

/** Terms of one icon when they differ from its pack's (a pack of vendor marks has one licence per icon). */
export interface IconSource {
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  attribution: string;
}

/** Icon payload as stored inside a chunk file. */
export interface ChunkIcon {
  name: string;
  /** Sanitized, id-prefixed SVG markup safe to inline. */
  svg: string;
  /** Intrinsic size (viewBox width/height); use for aspect ratio. */
  w: number;
  h: number;
  /** True when colors were converted to `currentColor`, i.e. the icon can be tinted with CSS `color`. */
  mono: boolean;
  /** Absent means `official`: artwork published by the brand or by the pack's own authors. */
  origin?: IconOrigin;
  /** Present only when this icon's terms differ from the pack's. */
  source?: IconSource;
}

/** The file `ChunkInfo.file` names. */
export interface IconChunk {
  icons: Record<string, ChunkIcon>;
}

/** A fully resolved icon. */
export interface Icon extends ChunkIcon {
  /** `<packId>:<slug>`. */
  key: string;
  packId: string;
  chunkId: string;
}

/** Where a hit sits in a product query's results: the product's own icon, icons related to it, or generic glyphs that only share a word. */
export type HitSection = 'match' | 'related' | 'other';

/** A search result; carries no SVG, fetch it with `getIcon(hit.key)`. */
export interface IconHit {
  key: string;
  name: string;
  tags: string;
  packId: string;
  chunkId: string;
  /** Relative relevance, higher is better. Only comparable within one query. */
  score: number;
  /** Set only for product queries (`snowflake`, `dbt`, `s3`); hits are then ordered match, related, other. */
  section?: HitSection;
}
