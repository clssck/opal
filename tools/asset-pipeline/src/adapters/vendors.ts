import { loadVendoredText } from "../fetch";
import type { RawIcon } from "../types";
import { VENDOR_ICONS } from "../vendors/icons";

/** Official marks of data-platform products, vendored at pinned commits; no category, so the pack is one alphabetical chunk. */
export async function loadVendors(): Promise<RawIcon[]> {
	return Promise.all(
		VENDOR_ICONS.map(async (icon): Promise<RawIcon> => ({
			slug: icon.slug,
			name: icon.name,
			tags: icon.tags,
			category: null,
			origin: "official",
			source: icon.source,
			svg: await loadVendoredText(icon.file, icon.sha256),
		})),
	);
}
