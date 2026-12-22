import type { ChunkIcon, SearchRow } from "@opal/canvas-assets";
import { inflateSync, strFromU8 } from "fflate";
import { getBrandChunk } from "#brand-icons";
import { chunks, search } from "./icons.generated";

export { credits, packs, trademarks } from "./icons.generated";

function decode<T>(base64: string): T {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return JSON.parse(strFromU8(inflateSync(bytes))) as T;
}

export const rows: readonly SearchRow[] = decode<SearchRow[]>(search);

const chunkByIcon = new Map(rows.map(([key, , , packId, chunkId]) => [key, `${packId}:${chunkId}`]));
type CatalogIcon = Pick<ChunkIcon, "svg" | "w" | "h" | "source">;
type CatalogChunk = Record<string, CatalogIcon>;
const cache = new Map<string, CatalogChunk>();
const CACHE_SIZE = 8;

/** Resolve a canonical catalog key synchronously, with no network or dynamic imports. */
export function getIcon(key: string): CatalogIcon {
	const chunkKey = chunkByIcon.get(key);
	if (chunkKey === undefined) throw new Error(`Unknown catalog icon: ${key}`);
	let chunk = cache.get(chunkKey);
	if (chunk) {
		cache.delete(chunkKey);
	} else {
		chunk = decode<CatalogChunk>(chunks[chunkKey] ?? getBrandChunk(chunkKey));
		if (cache.size === CACHE_SIZE) cache.delete(cache.keys().next().value!);
	}
	cache.set(chunkKey, chunk);
	return chunk[key]!;
}
