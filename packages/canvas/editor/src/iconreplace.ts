import type { Asset, Id, ImageElement, Scene } from "@opal/canvas-model";

/** Dropped icon key -> the key of the icon that replaced it (`PackIndex.replaced` of the icon packs). */
export type IconReplacements = Readonly<Record<string, string>>;

/** Pack icons: the elements showing `source.iconKey`s the packs dropped. Uploads and other icons are not listed. */
function droppedImages(scene: Scene, replaced: IconReplacements): { el: ImageElement; winner: string }[] {
	const out: { el: ImageElement; winner: string }[] = [];
	for (const el of scene.elements) {
		if (el.type !== "image") continue;
		const key = scene.assets[el.assetId]?.source?.iconKey;
		const winner = key === undefined ? undefined : Object.hasOwn(replaced, key) ? replaced[key] : undefined;
		if (winner !== undefined && winner !== key) out.push({ el, winner });
	}
	return out;
}

/** The replacement icon keys `scene` needs loaded before `planIconReplacements` can run; empty when it shows no dropped icon. */
export function neededIcons(scene: Scene, replaced: IconReplacements): string[] {
	return [...new Set(droppedImages(scene, replaced).map((d) => d.winner))];
}

/** `planIconReplacements`' result: image element patches and the assets they point at. */
export interface IconReplacementPlan {
	patches: Map<Id, Partial<ImageElement>>;
	assets: Record<Id, Asset>;
}

/**
 * How to swap every image showing a dropped icon for its replacement, or null when there is none to swap.
 * `winners` holds the loaded replacement assets by icon key; an element whose replacement is missing is left alone.
 * The element keeps its centre and angle, and the replacement is fitted into the old box at its own aspect ratio
 * (a wide wordmark box becomes a square symbol as tall as the box). An asset the scene already has for the
 * replacement key is reused. The result names the replacement's key in `source`, which is not dropped, so planning
 * again on the swapped scene gives null.
 */
export function planIconReplacements(
	scene: Scene,
	replaced: IconReplacements,
	winners: ReadonlyMap<string, Asset>,
): IconReplacementPlan | null {
	const patches = new Map<Id, Partial<ImageElement>>();
	const assets: Record<Id, Asset> = {};
	const present = new Map<string, Asset>();
	for (const asset of Object.values(scene.assets))
		if (asset.source !== undefined && !present.has(asset.source.iconKey)) present.set(asset.source.iconKey, asset);

	for (const { el, winner } of droppedImages(scene, replaced)) {
		const asset = present.get(winner) ?? winners.get(winner);
		if (!asset) continue;
		if (scene.assets[asset.id] === undefined) assets[asset.id] = asset;
		const patch: Partial<ImageElement> = { assetId: asset.id };
		if (el.w > 0 && el.h > 0 && asset.width > 0 && asset.height > 0) {
			const k = Math.min(el.w / asset.width, el.h / asset.height);
			const w = asset.width * k;
			const h = asset.height * k;
			patch.x = el.x + (el.w - w) / 2;
			patch.y = el.y + (el.h - h) / 2;
			patch.w = w;
			patch.h = h;
		}
		patches.set(el.id, patch);
	}
	return patches.size === 0 ? null : { patches, assets };
}
