import {
	createScene,
	type Asset,
	type Element,
	type Id,
	type Presentation,
	type Scene,
	type SceneSettings,
} from "@opal/canvas-model";
import { LIMITS, type SceneDelta, type ServerOpsMsg } from "./protocol";

/** What the room persists next to the scene (`boards.live`): removal tombstones so stale edits cannot resurrect elements. */
export interface LiveState {
	/** Id -> version the element had when removed, plus one. An incoming edit must beat it to bring the element back. */
	tombstones: Record<Id, number>;
	/** Id -> ms epoch of the removal, for pruning. */
	deletedAt: Record<Id, number>;
}

export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Ids whose last change the room remembers for `changesSince`: twice the element cap, so a board at the cap can still be fully rewritten once. */
const JOURNAL_MAX_IDS = 2 * LIMITS.sceneElements;

export function emptyLive(): LiveState {
	return { tombstones: {}, deletedAt: {} };
}

/** Parse `boards.live`; anything malformed reads as "no tombstones". */
export function parseLive(json: string): LiveState {
	let raw: unknown;
	try {
		raw = JSON.parse(json);
	} catch {
		return emptyLive();
	}
	const live = emptyLive();
	if (typeof raw !== "object" || raw === null) return live;
	const { tombstones, deletedAt } = raw as { tombstones?: unknown; deletedAt?: unknown };
	if (typeof tombstones === "object" && tombstones !== null) {
		for (const [id, v] of Object.entries(tombstones))
			if (typeof v === "number" && Number.isFinite(v)) live.tombstones[id] = v;
	}
	if (typeof deletedAt === "object" && deletedAt !== null) {
		for (const [id, v] of Object.entries(deletedAt))
			if (typeof v === "number" && Number.isFinite(v)) live.deletedAt[id] = v;
	}
	return live;
}

export interface OpsInput {
	elements: readonly Element[];
	removed: readonly Id[];
	order?: readonly Id[];
}

export interface OpsResult {
	/** Goes to every client in the room, including the author. Null when nothing changed. */
	broadcast: ServerOpsMsg | null;
	/** Goes to the author only: what the server holds for ids it refused to change. Null when everything was accepted. */
	correction: ServerOpsMsg | null;
	/** One sentence per element refused by `check`. */
	problems: string[];
}

/**
 * Server-side state of one open board and the convergence rule: per element last-writer-wins on `version`, removals
 * as tombstones, z-order owned by the server (new elements append; a client `order` replaces it).
 *
 * Insertion order of `elements` is the z-order, bottom first.
 *
 * Every change that alters what a client would see advances `seq`, and the room remembers which ids, settings and
 * assets each `seq` touched. That is what lets `changesSince(seq)` answer "what happened after this point" without
 * keeping copies of old scenes. The sequence lives in memory only: a room opened from storage starts again at 0.
 */
export class RoomState {
	readonly elements = new Map<Id, Element>();
	assets: Record<Id, Asset>;
	settings: SceneSettings;
	presentation: Presentation | undefined;
	private readonly tombstones = new Map<Id, number>();
	private readonly deletedAt = new Map<Id, number>();
	/** Last id in z-order; `undefined` once unknown (after removing it or reordering). */
	private tailId: Id | null | undefined = null;
	private clock = 0;
	/** Id -> `clock` of its last change (changed, added or removed), oldest change first. */
	private readonly touched = new Map<Id, number>();
	private readonly assetsTouched = new Map<Id, number>();
	/** `clock` of the last change that added an element or moved one in the z-order (what makes a delta carry the order). */
	private placedAt = 0;
	private settingsAt = 0;
	private presentationAt = 0;
	/** `changesSince` can only answer for a `seq` at or above this: older changes were forgotten or cannot be expressed. */
	private floor = 0;

	constructor(
		scene: Scene = createScene(),
		live: LiveState = emptyLive(),
		private readonly journalLimit = JOURNAL_MAX_IDS,
	) {
		for (const el of scene.elements) this.elements.set(el.id, el);
		this.assets = scene.assets;
		this.settings = scene.settings;
		this.presentation = scene.presentation;
		for (const [id, v] of Object.entries(live.tombstones)) {
			// A tombstone for an id that is still in the scene is stale (the element came back); drop it.
			if (!this.elements.has(id)) this.tombstones.set(id, v);
		}
		for (const [id, at] of Object.entries(live.deletedAt)) if (this.tombstones.has(id)) this.deletedAt.set(id, at);
		this.tailId = undefined;
	}

	get size(): number {
		return this.elements.size;
	}

	/** Number of changes applied since this object was created. Two moments with the same `seq` hold the same scene. */
	get seq(): number {
		return this.clock;
	}

	orderIds(): Id[] {
		return [...this.elements.keys()];
	}

	toScene(): Scene {
		const scene: Scene = {
			kind: "mewdraw",
			version: 1,
			elements: [...this.elements.values()],
			assets: this.assets,
			settings: this.settings,
		};
		if (this.presentation) scene.presentation = this.presentation;
		return scene;
	}

	toLive(): LiveState {
		return { tombstones: Object.fromEntries(this.tombstones), deletedAt: Object.fromEntries(this.deletedAt) };
	}

	tombstoneCount(): number {
		return this.tombstones.size;
	}

	/** Forget tombstones older than the TTL. Returns how many were dropped. */
	prune(now: number, ttl = TOMBSTONE_TTL_MS): number {
		let dropped = 0;
		for (const [id, at] of this.deletedAt) {
			if (now - at <= ttl) continue;
			this.deletedAt.delete(id);
			this.tombstones.delete(id);
			dropped++;
		}
		return dropped;
	}

	private tail(): Id | null {
		if (this.tailId === undefined) {
			let last: Id | null = null;
			for (const id of this.elements.keys()) last = id;
			this.tailId = last;
		}
		return this.tailId;
	}

	private advance(): number {
		return ++this.clock;
	}

	private touch(id: Id, at: number): void {
		// Re-inserting keeps the map ordered by last change, which is what `trimJournal` relies on.
		this.touched.delete(id);
		this.touched.set(id, at);
	}

	/** Forget the oldest changes once the journal is over its limit; claims older than what was forgotten fall back to the whole scene. */
	private trimJournal(): void {
		if (this.touched.size <= this.journalLimit) return;
		let drop = this.touched.size - Math.floor(this.journalLimit / 2);
		for (const [id, at] of this.touched) {
			if (drop-- <= 0) break;
			this.floor = Math.max(this.floor, at);
			this.touched.delete(id);
		}
	}

	/** A change the journal cannot express (assets removed): claims from before it can only be answered with the whole scene. */
	private breakJournal(): void {
		this.floor = this.advance();
		this.touched.clear();
		this.assetsTouched.clear();
	}

	/**
	 * What changed after the room was at `seq`: applying it to the scene the room held then gives the scene it holds now.
	 * Null when the journal cannot say (that `seq` is older than what it keeps, or was never reached).
	 */
	changesSince(seq: number): Omit<SceneDelta, "since"> | null {
		if (!Number.isInteger(seq) || seq < this.floor || seq > this.clock) return null;
		const elements: Element[] = [];
		const removed: Id[] = [];
		for (const [id, at] of this.touched) {
			if (at <= seq) continue;
			const el = this.elements.get(id);
			if (el) elements.push(el);
			else removed.push(id);
		}
		const delta: Omit<SceneDelta, "since"> = { elements, removed };
		if (this.placedAt > seq) delta.order = this.orderIds();
		if (this.settingsAt > seq) delta.settings = this.settings;
		if (this.presentationAt > seq) delta.presentation = this.presentation ?? null;
		let assets: Record<Id, Asset> | undefined;
		for (const [id, at] of this.assetsTouched) {
			const asset = at > seq ? this.assets[id] : undefined;
			if (asset) (assets ??= {})[id] = asset;
		}
		if (assets) delta.assets = assets;
		return delta;
	}

	/**
	 * Apply one client's edit. Elements are processed before removals before `order`. For every id in the message the
	 * author receives exactly one answer: the broadcast (accepted) or the correction (refused), which is what lets
	 * clients track their unacknowledged edits.
	 *
	 * An incoming element is accepted when its version is at least the stored one (or, for an unknown id, beats its
	 * tombstone). It is stored with `version = max(incoming, stored + 1)`.
	 */
	applyOps(by: string, ops: OpsInput, check?: (el: Element) => string | null, now = Date.now()): OpsResult {
		const accepted: Element[] = [];
		const removed: Id[] = [];
		const after: Record<Id, Id | null> = {};
		let hasAfter = false;
		const fixEls: Element[] = [];
		const fixGone: Id[] = [];
		const problems: string[] = [];

		const removing = new Set(ops.removed);
		const latest = new Map<Id, Element>();
		for (const el of ops.elements) if (!removing.has(el.id)) latest.set(el.id, el);

		for (const el of latest.values()) {
			const problem = check?.(el) ?? null;
			const stored = this.elements.get(el.id);
			if (problem !== null) {
				problems.push(problem);
				if (stored) fixEls.push(stored);
				else fixGone.push(el.id);
				continue;
			}
			if (stored) {
				if (el.version < stored.version) {
					fixEls.push(stored);
					continue;
				}
				const next = el.version > stored.version ? el : { ...el, version: stored.version + 1 };
				this.elements.set(el.id, next);
				accepted.push(next);
				continue;
			}
			const tomb = this.tombstones.get(el.id);
			if (tomb !== undefined && el.version <= tomb) {
				fixGone.push(el.id);
				continue;
			}
			this.tombstones.delete(el.id);
			this.deletedAt.delete(el.id);
			after[el.id] = this.tail();
			hasAfter = true;
			const next = el.version >= 1 ? el : { ...el, version: 1 };
			this.elements.set(el.id, next);
			this.tailId = el.id;
			accepted.push(next);
		}

		for (const id of removing) {
			const stored = this.elements.get(id);
			if (!stored) {
				fixGone.push(id);
				continue;
			}
			this.elements.delete(id);
			if (this.tailId === id) this.tailId = undefined;
			this.tombstones.set(id, stored.version + 1);
			this.deletedAt.set(id, now);
			removed.push(id);
		}

		let order: Id[] | undefined;
		if (ops.order && this.reorder(ops.order)) order = this.orderIds();

		if (accepted.length > 0 || removed.length > 0 || order) {
			const at = this.advance();
			for (const el of accepted) this.touch(el.id, at);
			for (const id of removed) this.touch(id, at);
			if (hasAfter || order) this.placedAt = at;
			this.trimJournal();
		}

		const broadcast: ServerOpsMsg | null =
			accepted.length > 0 || removed.length > 0 || order
				? { t: "ops", elements: accepted, removed, ...(order ? { order } : {}), ...(hasAfter ? { after } : {}), by }
				: null;
		const correction: ServerOpsMsg | null =
			fixEls.length > 0 || fixGone.length > 0
				? { t: "ops", elements: fixEls, removed: fixGone, by: null, correction: true }
				: null;
		return { broadcast, correction, problems };
	}

	/** Replace the z-order: listed ids first in the given order (unknown ones dropped), unlisted ones after, unchanged. */
	private reorder(order: readonly Id[]): boolean {
		const next = new Map<Id, Element>();
		for (const id of order) {
			const el = this.elements.get(id);
			if (el && !next.has(id)) next.set(id, el);
		}
		for (const [id, el] of this.elements) if (!next.has(id)) next.set(id, el);
		let same = true;
		const a = this.elements.keys();
		for (const id of next.keys()) {
			if (a.next().value !== id) {
				same = false;
				break;
			}
		}
		if (same) return false;
		this.elements.clear();
		for (const [id, el] of next) this.elements.set(id, el);
		this.tailId = undefined;
		return true;
	}

	/** Replace settings and/or the deck. Returns what changed so the caller can relay exactly that. */
	setSettings(
		settings: SceneSettings | undefined,
		presentation: Presentation | null | undefined,
	): { settings?: SceneSettings; presentation?: Presentation | null } | null {
		const out: { settings?: SceneSettings; presentation?: Presentation | null } = {};
		if (settings && (settings.background !== this.settings.background || settings.grid !== this.settings.grid)) {
			this.settings = { ...this.settings, ...settings };
			out.settings = this.settings;
		}
		if (presentation !== undefined) {
			const next = presentation ?? undefined;
			if (JSON.stringify(next) !== JSON.stringify(this.presentation)) {
				this.presentation = next;
				out.presentation = presentation;
			}
		}
		if (out.settings === undefined && out.presentation === undefined) return null;
		const at = this.advance();
		if (out.settings !== undefined) this.settingsAt = at;
		if (out.presentation !== undefined) this.presentationAt = at;
		return out;
	}

	/**
	 * Add assets the room does not hold yet, and let an uploaded copy (`hash`, no inline `data`) replace the inline one it
	 * held under the same id. Returns what changed.
	 */
	mergeAssets(assets: Record<Id, Asset>): Record<Id, Asset> | null {
		let added: Record<Id, Asset> | null = null;
		for (const [id, asset] of Object.entries(assets)) {
			if (Object.hasOwn(this.assets, id)) {
				const held = this.assets[id];
				const upgrade = held?.data !== undefined && asset.data === undefined && asset.hash !== undefined;
				if (!upgrade) continue;
			}
			added ??= {};
			added[id] = asset;
		}
		if (added) {
			this.assets = { ...this.assets, ...added };
			const at = this.advance();
			for (const id of Object.keys(added)) this.assetsTouched.set(id, at);
		}
		return added;
	}

	/**
	 * Replace the whole scene from a server-side write (REST `PUT /scene`, version restore). Changed elements get
	 * `version = max(incoming, stored + 1)` so connected clients accept them; missing ones are tombstoned; the order
	 * follows the incoming scene. Returns the messages to broadcast (all with `by: null`).
	 */
	replaceScene(
		scene: Scene,
		now = Date.now(),
	): {
		ops: ServerOpsMsg | null;
		settings: { settings?: SceneSettings; presentation?: Presentation | null } | null;
		assets: Record<Id, Asset> | null;
		removedAssets: Id[];
	} {
		const incoming = new Set(scene.elements.map((e) => e.id));
		const removing: Id[] = [];
		for (const id of this.elements.keys()) if (!incoming.has(id)) removing.push(id);
		const changed: Element[] = [];
		for (const el of scene.elements) {
			const stored = this.elements.get(el.id);
			if (stored && sameContent(stored, el)) continue;
			changed.push(el);
		}
		const result = this.applyOps(
			"",
			{
				elements: changed.map((el) => this.forceVersion(el)),
				removed: removing,
				order: scene.elements.map((e) => e.id),
			},
			undefined,
			now,
		);
		const ops = result.broadcast ? { ...result.broadcast, by: null } : null;
		const settings = this.setSettings(scene.settings, scene.presentation ?? null);
		const gone = Object.keys(this.assets).filter((id) => !Object.hasOwn(scene.assets, id));
		const assets = this.mergeAssets(scene.assets);
		if (gone.length > 0) {
			const kept: Record<Id, Asset> = {};
			for (const [id, asset] of Object.entries(this.assets)) if (Object.hasOwn(scene.assets, id)) kept[id] = asset;
			this.assets = kept;
			this.breakJournal();
		}
		return { ops, settings, assets, removedAssets: gone };
	}

	private forceVersion(el: Element): Element {
		const stored = this.elements.get(el.id);
		const tomb = this.tombstones.get(el.id);
		const floor = Math.max(stored ? stored.version + 1 : 0, tomb !== undefined ? tomb + 1 : 0);
		return el.version >= floor ? el : { ...el, version: floor };
	}
}

function sameContent(a: Element, b: Element): boolean {
	return JSON.stringify({ ...a, version: 0 }) === JSON.stringify({ ...b, version: 0 });
}
