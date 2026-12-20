import { type Asset, type Scene, usedAssetIds } from "@opal/canvas-model";
import { base64Encode, utf8Decode } from "./bytes";

/** Fetch one server asset. The default is a same-origin request; hosts add share-link headers. */
export type AssetFetch = (src: string) => Promise<Response>;

const sameOrigin: AssetFetch = (src) => fetch(src, { credentials: "same-origin" });

/**
 * Copy of `scene` in which every asset stored on the server (`src` without inline `data`) that an image element shows
 * carries its bytes, so the synchronous exporters (Excalidraw, draw.io, SVG/PNG with embedded payloads) and the
 * renderer's picture exports are self-contained. Server assets no element shows (leftovers of deleted images, which
 * the server may no longer serve) are neither fetched nor kept. Assets that already have data are untouched; the scene
 * is returned as is when nothing needs fetching or dropping. Each distinct image is fetched once. Throws when an image
 * cannot be fetched: an export must not silently lose pictures.
 */
export async function inlineAssets(scene: Scene, fetchAsset: AssetFetch = sameOrigin): Promise<Scene> {
	const used = usedAssetIds(scene.elements);
	const remote = Object.values(scene.assets).filter((a) => a.data === undefined && a.src !== undefined);
	if (remote.length === 0) return scene;
	const pending = remote.filter((a) => used.has(a.id));

	const loaded = new Map<string, Promise<string>>();
	const load = (asset: Asset): Promise<string> => {
		const src = asset.src!;
		let job = loaded.get(src);
		if (!job) {
			job = (async () => {
				const res = await fetchAsset(src);
				if (!res.ok) throw new Error(`Could not load image ${asset.id} (HTTP ${res.status}).`);
				const bytes = new Uint8Array(await res.arrayBuffer());
				return asset.mime === "image/svg+xml" ? utf8Decode(bytes) : `data:${asset.mime};base64,${base64Encode(bytes)}`;
			})();
			loaded.set(src, job);
		}
		return job;
	};

	const assets: Scene["assets"] = { ...scene.assets };
	for (const asset of remote) if (!used.has(asset.id)) delete assets[asset.id];
	await Promise.all(
		pending.map(async (asset) => {
			const { src: _src, ...rest } = asset;
			assets[asset.id] = { ...rest, data: await load(asset) };
		}),
	);
	return { ...scene, assets };
}
