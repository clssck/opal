import type { Element, Id, Scene } from "@opal/canvas-model";
import type { SceneDelta } from "./protocol";

/** A batch of server-side changes to fold into a local element list without touching history. */
export interface RemoteUpdate {
	/** Replace elements with the same id; unknown ids are inserted (see `after`). */
	elements: readonly Element[];
	removed: readonly Id[];
	/** Full z-order: listed ids first in this order, everything else after, keeping its relative order. */
	order?: readonly Id[];
	/** Insert (or move) these ids right after the given element; null puts them first. Unlisted new ids append. */
	after?: Readonly<Record<Id, Id | null>>;
}

export function isEmptyUpdate(u: RemoteUpdate): boolean {
	return u.elements.length === 0 && u.removed.length === 0 && !u.order;
}

/**
 * Pure merge of a `RemoteUpdate` into a local element list; returns the same array when nothing changes. This is the
 * single definition of "apply remote ops" for both the editor `Store` and the convergence tests.
 */
export function applyRemote(local: Element[], update: RemoteUpdate): Element[] {
	if (isEmptyUpdate(update)) return local;
	let next: Element[] = local.slice();
	let changed = false;

	if (update.removed.length > 0) {
		const gone = new Set(update.removed);
		const kept = next.filter((e) => !gone.has(e.id));
		if (kept.length !== next.length) {
			next = kept;
			changed = true;
		}
	}

	if (update.elements.length > 0) {
		const index = new Map<Id, number>();
		for (let i = 0; i < next.length; i++) index.set(next[i]!.id, i);
		const placed: Element[] = [];
		for (const el of update.elements) {
			const i = index.get(el.id);
			if (i === undefined) {
				placed.push(el);
				continue;
			}
			if (next[i] !== el) {
				next[i] = el;
				changed = true;
			}
			if (update.after && Object.hasOwn(update.after, el.id)) placed.push(el);
		}
		for (const el of placed) {
			const existing = next.findIndex((e) => e.id === el.id);
			if (existing >= 0) next.splice(existing, 1);
			const pred = update.after && Object.hasOwn(update.after, el.id) ? update.after[el.id] : undefined;
			let at = next.length;
			if (pred === null) at = 0;
			else if (pred !== undefined) {
				const p = next.findIndex((e) => e.id === pred);
				if (p >= 0) at = p + 1;
			}
			next.splice(at, 0, el);
			changed = true;
		}
	}

	if (update.order) {
		const byId = new Map<Id, Element>();
		for (const e of next) byId.set(e.id, e);
		const listed = new Set<Id>();
		const ordered: Element[] = [];
		for (const id of update.order) {
			const e = byId.get(id);
			if (e && !listed.has(id)) {
				listed.add(id);
				ordered.push(e);
			}
		}
		for (const e of next) if (!listed.has(e.id)) ordered.push(e);
		if (ordered.some((e, i) => e !== next[i])) {
			next = ordered;
			changed = true;
		}
	}

	return changed ? next : local;
}

/**
 * The room's current scene, from the scene its stored revision `delta.since` held and the `delta` the room sent for it.
 * Elements keep the base order (changed ones in place, removed ones dropped) unless the delta carries the z-order.
 */
export function applyDelta(base: Scene, delta: SceneDelta): Scene {
	const gone = new Set(delta.removed);
	const changed = new Map<Id, Element>();
	for (const el of delta.elements) changed.set(el.id, el);

	const kept = new Map<Id, Element>();
	for (const el of base.elements) if (!gone.has(el.id)) kept.set(el.id, changed.get(el.id) ?? el);
	for (const [id, el] of changed) if (!kept.has(id)) kept.set(id, el);

	let elements: Element[];
	if (delta.order) {
		elements = [];
		for (const id of delta.order) {
			const el = kept.get(id);
			if (!el) continue;
			elements.push(el);
			kept.delete(id);
		}
		for (const el of kept.values()) elements.push(el);
	} else {
		elements = [...kept.values()];
	}

	const { presentation: held, ...rest } = base;
	const scene: Scene = {
		...rest,
		elements,
		settings: delta.settings ?? base.settings,
		assets: delta.assets ? { ...base.assets, ...delta.assets } : base.assets,
	};
	const presentation = delta.presentation === undefined ? held : (delta.presentation ?? undefined);
	if (presentation) scene.presentation = presentation;
	return scene;
}
