import { DATA_ICONS, SVG_ROOT } from "../data-pack/icons";
import type { RawIcon } from "../types";

/** Original Mewdraw artwork: no upstream, so no download or hash pin; the sources are the files in `data-pack/`. */
export async function loadData(): Promise<RawIcon[]> {
	return DATA_ICONS.map((icon): RawIcon => {
		const body = icon.nudge
			? `<g transform="translate(${icon.nudge[0]} ${icon.nudge[1]})">${icon.body}</g>`
			: icon.body;
		return {
			slug: icon.slug,
			name: icon.name,
			tags: icon.tags,
			category: icon.category,
			origin: "generated",
			svg: `<svg ${SVG_ROOT}>${body}</svg>`,
		};
	});
}
