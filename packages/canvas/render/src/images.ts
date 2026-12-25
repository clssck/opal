import { fetchAsset } from "@opal/dom/assets";
import type { Asset, Id } from "@opal/canvas-model";
import type { ImageSource } from "./paint";
import { tintSvg } from "./palette";
import { inlineBytes } from "./dataUrl";

interface Entry {
	asset: Asset;
	/** Pixel identity the entry decodes (`hash`, else `src`, else `data`); a different one starts a fresh entry. */
	source: string;
	svg: boolean;
	/** Unknown until the SVG has been read. False: one bitmap serves every theme. */
	tintable?: boolean;
	/** Keyed by the ink `currentColor` was painted in (empty: as authored); a bitmap that never changes sits under the empty key. */
	bitmaps: Map<string, ImageBitmap>;
	/** Bytes held by `bitmaps`. */
	bytes: number;
	/** Long side of the raster decode in `bitmaps`, in pixels (0: none). */
	px: number;
	/** Long side of the image as stored, in pixels (0: unknown until decoded at full size). */
	natural: number;
	/** Largest long side, in device pixels, a draw has asked for. */
	want: number;
	/** Long side the latest frame reported to `drawn` drew it at, in device pixels (0: not reported yet). */
	seen: number;
	/** Downloaded bytes of a server raster image, so a re-decode after eviction needs no request. */
	blob?: Blob;
	/** Downloaded markup of a server SVG, for the same reason. */
	svgText?: string;
	/** Decoding failed; a server download is retried by a `sync` at least `RETRY_AFTER_MS` later. */
	failedAt?: number;
	/** LRU position (higher: used more recently) and the time of the last draw. */
	used: number;
	drawnAt: number;
	/** Decode jobs for this exact asset revision, keyed by the ink slot. */
	pending: Map<string, DecodeJob>;
}

interface DecodeJob {
	e: Entry;
	ink: string | undefined;
	slot: string;
	promise: Promise<void>;
	resolve: () => void;
	queued: boolean;
}

export interface ImageStoreOptions {
	/**
	 * Called when an asset's bitmaps were dropped (evicted or forgotten), before they are closed, so whoever mirrors
	 * them (the render host) lets go of its copy too.
	 */
	onDrop?: (assetId: Id) => void;
	/**
	 * Decoded bytes kept before images not drawn recently are evicted. Default 128 MiB; the render worker mirrors the
	 * store, so the process holds up to twice this.
	 */
	budgetBytes?: number;
	/** Long side raster images are decoded at before any draw asked for a size. Default 1024; `Infinity` decodes at full size. */
	initialPx?: number;
}

/** Default `budgetBytes`. */
export const IMAGE_BUDGET_BYTES = 128 * 1024 * 1024;
/** Images drawn within this many milliseconds are never evicted, so the pictures on screen cannot thrash. */
const PIN_MS = 1000;
/** Smallest long side a raster image is decoded at, so tiny draws do not re-decode at every zoom step. */
const MIN_DECODE_PX = 256;
/** Browser decoders and SVG canvases allowed to allocate at the same time. */
const MAX_CONCURRENT_DECODES = 4;

/** Power-of-two decode size for a draw of `px` device pixels, so zooming re-decodes once per doubling. */
function decodeBucket(px: number): number {
	return Math.max(MIN_DECODE_PX, 2 ** Math.ceil(Math.log2(Math.max(px, 1))));
}

/**
 * Decodes scene assets into `ImageBitmap`s on the main thread (SVG needs an `<img>`, which does not exist in workers)
 * and reports each one as it becomes ready.
 *
 * Memory is bounded twice over. Raster images are decoded at the size they are drawn at (the largest long side a
 * draw has asked for, in device pixels, rounded up to a power of two and capped by the stored size), and re-decoded
 * larger when a draw needs more; until the sharper bitmap lands the smaller one stands in. And the decoded bytes are
 * kept under `budgetBytes`: past it, the least recently used assets not drawn in the last `PIN_MS` (nor in the last
 * frame reported to `drawn`) are evicted and their bitmaps closed. An evicted image keeps its downloaded bytes and
 * is decoded again the next time it is drawn. SVG assets are rasterised at up to 4x their intrinsic size, capped at
 * 1024 px on the long side. Artwork keeps its authored colours in every theme; the only thing a theme changes is
 * what `currentColor` paints (`tintSvg`), so single-tone glyphs are rasterised once per ink and brand logos and
 * raster images once.
 */
export class ImageStore implements ImageSource {
	private readonly entries = new Map<Id, Entry>();
	private readonly pending = new Set<Promise<void>>();
	private readonly queue: DecodeJob[] = [];
	private activeDecodes = 0;
	/** Estimated bytes allocated by active decodes but not yet represented in `bytes`. */
	private reservedBytes = 0;
	/** Assets the last frame passed to `drawn` showed. */
	private onScreen = new Set<Id>();
	private ink: string | undefined;
	private bytes = 0;
	private clock = 0;
	/** A later trim is scheduled: over budget only because of pins that expire soon, and an idle board draws no frame that would trim then. */
	private trimScheduled = false;
	private readonly onDrop: (assetId: Id) => void;
	private readonly budget: number;
	private readonly initialPx: number;

	constructor(
		private readonly onReady: (assetId: Id, bitmap: ImageBitmap) => void = () => {},
		options: ImageStoreOptions = {},
	) {
		this.onDrop = options.onDrop ?? (() => {});
		this.budget = options.budgetBytes ?? IMAGE_BUDGET_BYTES;
		this.initialPx = options.initialPx ?? 1024;
	}

	/** Decoded bytes held. */
	get decodedBytes(): number {
		return this.bytes;
	}

	private slot(e: Entry): string {
		return e.tintable === false ? "" : (this.ink ?? "");
	}

	/** The bitmap to draw: while the glyph in the current ink decodes, the version already decoded in another ink stands in. */
	private shown(e: Entry): ImageBitmap | undefined {
		return e.bitmaps.get(this.slot(e)) ?? e.bitmaps.values().next().value;
	}

	/**
	 * The bitmap for `assetId`, drawn `px` device pixels on its long side. Counts as a use: an evicted image is
	 * decoded again (undefined until it is), and one drawn larger than decoded is re-decoded sharper.
	 */
	get(assetId: Id, px = 0): ImageBitmap | undefined {
		const e = this.entries.get(assetId);
		if (!e) return undefined;
		this.touch(e, px);
		return this.shown(e);
	}

	/**
	 * Report the images a frame drew elsewhere (the render host), as asset id and long side in device pixels, missing
	 * ones included. They count as used, stay decoded while they remain on screen, and are decoded (again, or sharper)
	 * when needed; images that left the screen become evictable.
	 */
	drawn(uses: Iterable<readonly [Id, number]>): void {
		this.onScreen = new Set();
		for (const [id, px] of uses) {
			this.onScreen.add(id);
			const e = this.entries.get(id);
			if (e) this.touch(e, px);
		}
		this.trim();
	}

	private touch(e: Entry, px: number): void {
		e.used = ++this.clock;
		e.drawnAt = performance.now();
		if (px > 0) e.seen = px;
		if (px > e.want) e.want = px;
		if (e.failedAt !== undefined) return;
		if (e.svg) {
			if (!e.bitmaps.has(this.slot(e))) this.load(e, this.ink, true);
		} else if (e.bitmaps.size === 0 || (e.want > e.px && e.px < e.natural)) {
			this.load(e, undefined, true);
		}
	}

	/** Decoded bitmaps so far, for replaying into a freshly created render host. */
	*bitmaps(): IterableIterator<[Id, ImageBitmap]> {
		for (const [id, e] of this.entries) {
			const bitmap = this.shown(e);
			if (bitmap) yield [id, bitmap];
		}
	}

	/** Paint SVG `currentColor` in `ink` (undefined: as authored), reporting the glyphs already decoded in it and decoding the rest. */
	setInk(ink: string | undefined): void {
		if (ink === this.ink) return;
		this.ink = ink;
		for (const [id, e] of this.entries) {
			// An evicted glyph is decoded in the new ink when it is next drawn.
			if (!e.svg || e.tintable === false || e.bitmaps.size === 0) continue;
			const ready = e.bitmaps.get(ink ?? "");
			if (ready) this.onReady(id, ready);
			else if (e.failedAt === undefined) this.load(e, ink, this.onScreen.has(id));
		}
	}

	/**
	 * Start decoding new or changed assets and forget removed ones. Only assets in `used` (the ones image elements show)
	 * are decoded, so a leftover in the table never costs a request; one that is shown again later is picked up by the next `sync`.
	 */
	sync(assets: Readonly<Record<Id, Asset>>, used: ReadonlySet<Id>): void {
		for (const [id, e] of this.entries) {
			if (!(id in assets) || !used.has(id)) this.forget(id, e, true);
		}
		const now = performance.now();
		for (const asset of Object.values(assets)) {
			if (!used.has(asset.id)) continue;
			// Pixel identity: swapping inline data for the uploaded copy of the same bytes (same hash) keeps the decoded bitmap.
			const source = asset.hash ?? asset.src ?? asset.data ?? "";
			const old = this.entries.get(asset.id);
			if (old?.source === source) {
				const retry =
					old.failedAt !== undefined && old.asset.data === undefined && now - old.failedAt >= RETRY_AFTER_MS;
				if (!retry) {
					old.asset = asset;
					continue;
				}
			}
			if (old) this.forget(asset.id, old, true);
			const svg = asset.mime === "image/svg+xml";
			const e: Entry = {
				asset,
				source,
				svg,
				bitmaps: new Map(),
				bytes: 0,
				px: 0,
				natural: Math.max(asset.width, asset.height) || 0,
				want: 0,
				seen: 0,
				used: 0,
				drawnAt: -Infinity,
				pending: new Map(),
			};
			this.entries.set(asset.id, e);
			this.load(e, svg ? this.ink : undefined);
		}
	}

	/** Drop an entry; `notify` tells `onDrop` when it held bitmaps. */
	private forget(id: Id, e: Entry, notify: boolean): void {
		this.evict(id, e, notify);
		for (let i = this.queue.length - 1; i >= 0; i--) {
			const job = this.queue[i]!;
			if (job.e !== e) continue;
			this.queue.splice(i, 1);
			this.finishQueued(job);
		}
		this.entries.delete(id);
	}

	/** Close an entry's bitmaps, keeping what is needed to decode it again. */
	private evict(id: Id, e: Entry, notify = true): void {
		if (e.bitmaps.size === 0) return;
		const closing = [...e.bitmaps.values()];
		e.bitmaps.clear();
		this.bytes -= e.bytes;
		e.bytes = 0;
		e.px = 0;
		// Come back near the size of the last draw, not the largest it ever had (an image zoomed into once would return at
		// full size for good). Not exactly it: motion frames draw at a lower device pixel ratio than settled ones, and a
		// decode sized for the motion frame would be redone for the settled one.
		e.want = Math.min(e.want, 2 * e.seen);
		if (notify) this.onDrop(id);
		for (const bitmap of closing) bitmap.close();
	}

	/**
	 * Evict least recently used assets until the decoded bytes fit the budget; ones on screen or drawn within `PIN_MS`
	 * stay. When only the latter keep it over budget, it runs again once their pin has expired.
	 */
	private trim(): void {
		if (this.bytes <= this.budget) return;
		const now = performance.now();
		const victims: [Id, Entry][] = [];
		let wake = Infinity;
		for (const [id, e] of this.entries) {
			if (e.bytes === 0 || this.onScreen.has(id)) continue;
			const age = now - e.drawnAt;
			if (age >= PIN_MS) victims.push([id, e]);
			else wake = Math.min(wake, PIN_MS - age);
		}
		victims.sort((a, b) => a[1].used - b[1].used);
		for (const [id, e] of victims) {
			if (this.bytes <= this.budget) break;
			this.evict(id, e);
		}
		if (this.bytes > this.budget) this.shrinkOnScreen();
		if (this.bytes > this.budget && wake < Infinity && !this.trimScheduled) {
			this.trimScheduled = true;
			// Headless hosts have no `window`.
			const host = typeof window === "undefined" ? self : window;
			host.setTimeout(() => {
				this.trimScheduled = false;
				this.trim();
			}, wake + 1);
		}
	}

	/**
	 * Over budget with only pictures on screen left to give: one decoded much larger than the latest frame draws it
	 * (zoomed in on, then out again) is decoded again at the size drawn now; the larger bitmap stands in until the smaller
	 * lands. Only more than twice the size counts as much larger, so frames drawn at a lower device pixel ratio while
	 * moving do not shrink what the settled frame then needs back.
	 */
	private shrinkOnScreen(): void {
		for (const id of this.onScreen) {
			const e = this.entries.get(id);
			if (!e || e.svg || e.failedAt !== undefined || e.seen <= 0 || 2 * decodeBucket(e.seen) >= e.px) continue;
			e.want = e.seen;
			this.load(e, undefined, true);
		}
	}

	private load(e: Entry, ink: string | undefined, priority = false): void {
		const slot = ink ?? "";
		const existing = e.pending.get(slot);
		if (existing) {
			if (priority && existing.queued) {
				const index = this.queue.indexOf(existing);
				if (index > 0) this.queue.unshift(...this.queue.splice(index, 1));
			}
			return;
		}
		const { promise, resolve } = Promise.withResolvers<void>();
		const job: DecodeJob = { e, ink, slot, promise, resolve, queued: true };
		e.pending.set(slot, job);
		this.pending.add(promise);
		if (priority) this.queue.unshift(job);
		else this.queue.push(job);
		this.pump();
	}

	/** Conservative bitmap bytes for the next decode, before browser allocation begins. */
	private decodeBytes(e: Entry): number {
		const { width, height } = e.asset;
		if (!(width > 0 && height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
			return 1024 * 1024 * 4;
		}
		let w = width;
		let h = height;
		if (e.svg) {
			const scale = Math.min(4, 1024 / Math.max(w, h));
			w = Math.max(1, Math.round(w * scale));
			h = Math.max(1, Math.round(h * scale));
		}
		// Reserve a raster's full intrinsic size: a draw can request a sharper decode while its download is pending.
		const bytes = Math.ceil(w) * Math.ceil(h) * 4;
		return Number.isSafeInteger(bytes) ? bytes : Number.MAX_SAFE_INTEGER;
	}

	/** Evict unpinned residents before admitting work whose reservation would exceed the bitmap budget. */
	private makeRoom(bytes: number): void {
		if (!Number.isFinite(this.budget) || this.bytes + this.reservedBytes + bytes <= this.budget) return;
		const now = performance.now();
		const victims = [...this.entries].filter(
			([id, e]) => e.bytes > 0 && !this.onScreen.has(id) && now - e.drawnAt >= PIN_MS,
		);
		victims.sort((a, b) => a[1].used - b[1].used);
		for (const [id, e] of victims) {
			if (this.bytes + this.reservedBytes + bytes <= this.budget) break;
			this.evict(id, e);
		}
	}

	/** Start queued work only after reserving both a concurrency slot and its estimated bitmap bytes. */
	private pump(): void {
		while (this.activeDecodes < MAX_CONCURRENT_DECODES && this.queue.length > 0) {
			const job = this.queue[0]!;
			if (this.entries.get(job.e.asset.id) !== job.e) {
				this.queue.shift();
				this.finishQueued(job);
				continue;
			}
			const bytes = this.decodeBytes(job.e);
			this.makeRoom(bytes);
			// One pinned or individually oversized image may exceed the resident budget, as before; never overlap it with
			// another decode. This preserves visible large images without reopening unbounded concurrent allocation.
			if (this.bytes + this.reservedBytes + bytes > this.budget && this.activeDecodes > 0) return;
			this.queue.shift();
			job.queued = false;
			this.activeDecodes++;
			this.reservedBytes += bytes;
			void this.decode(job.e, job.ink).then(
				(result) => this.finish(job, bytes, result),
				() => this.finish(job, bytes),
			);
		}
	}

	private finish(job: DecodeJob, reserved: number, result?: { bitmap: ImageBitmap; tintable: boolean }): void {
		this.activeDecodes--;
		this.reservedBytes -= reserved;
		const { e, ink } = job;
		const id = e.asset.id;
		if (!result) {
			// An undecodable asset stays a dashed placeholder; it must not break the scene. A failed download is retried
			// by a later `sync` once a few seconds have passed (offline, or a share link that was still loading).
			e.failedAt = performance.now();
		} else if (this.entries.get(id) !== e) {
			result.bitmap.close();
		} else {
			const { bitmap, tintable } = result;
			const before = this.shown(e);
			e.tintable = tintable;
			const slot = tintable ? (ink ?? "") : "";
			const old = e.bitmaps.get(slot);
			e.bitmaps.set(slot, bitmap);
			const delta = bitmap.width * bitmap.height * 4 - (old ? old.width * old.height * 4 : 0);
			e.bytes += delta;
			this.bytes += delta;
			if (!e.svg) e.px = Math.max(bitmap.width, bitmap.height);
			e.used = ++this.clock;
			old?.close();
			// Nothing but a draw pins an entry, so a decode nobody drew yet can be the one evicted when the budget is tight.
			this.trim();
			const shown = this.shown(e);
			if (shown && shown !== before) this.onReady(id, shown);
		}
		this.finishQueued(job);
		this.pump();
	}

	private finishQueued(job: DecodeJob): void {
		if (job.e.pending.get(job.slot) === job) job.e.pending.delete(job.slot);
		this.pending.delete(job.promise);
		job.resolve();
	}

	/** `tintable` is true when the SVG paints with `currentColor`, so the bitmap depends on `ink`. */
	private async decode(e: Entry, ink: string | undefined): Promise<{ bitmap: ImageBitmap; tintable: boolean }> {
		const { asset } = e;
		if (!e.svg) {
			// `createImageBitmap` decodes off the main thread. The size is chosen once the bytes are in, so draws reported
			// while they downloaded count.
			const blob =
				e.blob ??
				(asset.data !== undefined
					? new Blob([inlineBytes(asset.data)], { type: asset.mime })
					: (e.blob = await fetcher(asset.src ?? "")));
			const side = decodeBucket(e.want || this.initialPx);
			const w = asset.width;
			const h = asset.height;
			if (!(w > 0 && h > 0) || side >= Math.max(w, h)) {
				const bitmap = await createImageBitmap(blob);
				e.natural = Math.max(bitmap.width, bitmap.height);
				return { bitmap, tintable: false };
			}
			const resize: ImageBitmapOptions =
				w >= h ? { resizeWidth: side, resizeQuality: "high" } : { resizeHeight: side, resizeQuality: "high" };
			return { bitmap: await createImageBitmap(blob, resize), tintable: false };
		}
		const authored = asset.data ?? (e.svgText ??= await (await fetcher(asset.src ?? "")).text());
		const tintable = /currentcolor/i.test(authored);
		const svg = tintable && ink !== undefined ? tintSvg(authored, ink) : authored;
		const img = new Image();
		img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
		await img.decode();
		const w = asset.width || img.naturalWidth || 64;
		const h = asset.height || img.naturalHeight || 64;
		const k = Math.min(4, 1024 / Math.max(w, h));
		const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("ImageStore: 2d context unavailable");
		ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
		return { bitmap: await createImageBitmap(canvas), tintable };
	}

	/** Resolves when every asset passed to `sync` has finished decoding (or failed). */
	async ready(): Promise<void> {
		while (this.pending.size > 0) await Promise.all(this.pending.values());
	}

	dispose(): void {
		for (const [id, e] of this.entries) this.forget(id, e, false);
	}
}

/** How long a failed server download is remembered before a later `sync` tries it again. */
const RETRY_AFTER_MS = 5000;

/** Bytes of a server asset (`Asset.src`). */
export type ImageFetcher = (src: string) => Promise<Blob>;

const sameOrigin: ImageFetcher = async (src) => {
	const res = await fetchAsset(src);
	if (!res.ok) throw new Error(`ImageStore: ${src} answered ${res.status}`);
	return res.blob();
};

let fetcher: ImageFetcher = sameOrigin;

/**
 * Set how server images are downloaded, for the canvas and for picture exports alike. The host uses it to add
 * credentials such as the share-link header; null restores the plain same-origin request.
 */
export function setImageFetcher(fn: ImageFetcher | null): void {
	fetcher = fn ?? sameOrigin;
}
