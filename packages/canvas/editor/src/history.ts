import type { Asset, Element, Id } from "@opal/canvas-model";
import type { Store } from "./store";

/**
 * Undo/redo over whole-scene snapshots. Elements are immutable and structurally shared, so a
 * snapshot is just the element array (pointers) plus the assets map and the selection; unchanged
 * elements cost nothing extra. Memory is bounded by an entry cap and a total pointer budget.
 */
export interface Snapshot {
	elements: Element[];
	assets: Record<Id, Asset>;
	selection: Id[];
}

interface Entry {
	label: string;
	before: Snapshot;
	after: Snapshot;
	/** Entries with the same key recorded close together are one undo step (nudges, slider drags). */
	key?: string;
	time: number;
}

export interface HistoryOptions {
	maxEntries?: number;
	/** Cap on the sum of element-array lengths over all entries. */
	maxPointers?: number;
	/** Window in ms during which same-key entries are combined. */
	coalesceMs?: number;
	now?: () => number;
}

export class History {
	private undoStack: Entry[] = [];
	private redoStack: Entry[] = [];
	private readonly maxEntries: number;
	private readonly maxPointers: number;
	private readonly coalesceMs: number;
	private readonly now: () => number;

	constructor(
		private readonly store: Store,
		opts: HistoryOptions = {},
	) {
		this.maxEntries = opts.maxEntries ?? 200;
		this.maxPointers = opts.maxPointers ?? 600_000;
		this.coalesceMs = opts.coalesceMs ?? 800;
		this.now = opts.now ?? (() => performance.now());
	}

	get canUndo(): boolean {
		return this.undoStack.length > 0;
	}

	get canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	get size(): number {
		return this.undoStack.length;
	}

	/** Capture the state to compare against when the operation finishes. */
	snapshot(): Snapshot {
		const { scene, selection } = this.store.state;
		return { elements: scene.elements, assets: scene.assets, selection: [...selection] };
	}

	/**
	 * Record the change since `before` as one undo step. Nothing is recorded when elements and
	 * assets are identical. With `key`, an immediately preceding step of the same key (within the
	 * coalesce window) absorbs this one so a burst of tiny edits undoes in one go.
	 */
	commit(label: string, before: Snapshot, key?: string): boolean {
		const after = this.snapshot();
		if (before.elements === after.elements && before.assets === after.assets) return false;
		const t = this.now();
		const last = this.undoStack[this.undoStack.length - 1];
		if (key && last && last.key === key && t - last.time <= this.coalesceMs && this.redoStack.length === 0) {
			last.after = after;
			last.time = t;
		} else {
			this.undoStack.push({ label, before, after, key, time: t });
			this.redoStack = [];
			this.prune();
		}
		this.store.touch("history");
		return true;
	}

	/** Run `fn` and record everything it changed as one step, even when it throws part way through. */
	transact<T>(label: string, fn: () => T, key?: string): T {
		const before = this.snapshot();
		try {
			return fn();
		} finally {
			this.commit(label, before, key);
		}
	}

	undo(): boolean {
		const e = this.undoStack.pop();
		if (!e) return false;
		this.redoStack.push(e);
		this.restore(e.before, e.after);
		this.sealTop();
		return true;
	}

	redo(): boolean {
		const e = this.redoStack.pop();
		if (!e) return false;
		this.undoStack.push(e);
		this.restore(e.after, e.before);
		this.sealTop();
		return true;
	}

	/** Whatever the user did before an undo or redo is finished: a later edit never joins it. */
	private sealTop(): void {
		const top = this.undoStack[this.undoStack.length - 1];
		if (top) top.key = undefined;
	}

	clear(): void {
		this.undoStack = [];
		this.redoStack = [];
		this.store.touch("history");
	}

	/**
	 * Replace an asset in every recorded snapshot (inline bytes for the uploaded copy of the same image) so undo and
	 * redo neither bring the old data back nor keep large data URLs alive. Not an undo step.
	 */
	replaceAsset(asset: Asset): void {
		const swap = (s: Snapshot): Snapshot =>
			asset.id in s.assets ? { ...s, assets: { ...s.assets, [asset.id]: asset } } : s;
		for (const entry of [...this.undoStack, ...this.redoStack]) {
			entry.before = swap(entry.before);
			entry.after = swap(entry.after);
		}
	}

	/**
	 * Go to `target`, the state on the far side of the step being reverted (`from` is the near side). When the document is
	 * still exactly `from`, that is a plain swap. When it moved on meanwhile (another collaborator's edits arrived), only
	 * the elements this step changed are put back, so undo never wipes out other people's work.
	 */
	private restore(target: Snapshot, from: Snapshot): void {
		const current = this.store.state.scene.elements;
		if (current === from.elements) {
			this.store.setElements(target.elements, target.assets);
		} else {
			this.store.setElements(mergeStep(current, from.elements, target.elements), {
				...this.store.state.scene.assets,
				...target.assets,
			});
		}
		const live = new Set(this.store.state.scene.elements.map((e) => e.id));
		this.store.setSelection(target.selection.filter((id) => live.has(id)));
		this.store.touch("history");
	}

	private prune(): void {
		let pointers = 0;
		for (const e of this.undoStack) pointers += e.before.elements.length;
		while (this.undoStack.length > this.maxEntries || (pointers > this.maxPointers && this.undoStack.length > 1)) {
			const dropped = this.undoStack.shift();
			if (!dropped) break;
			pointers -= dropped.before.elements.length;
		}
	}
}

/** Put the elements that differ between `from` and `target` back to their `target` state inside `current`. */
function mergeStep(current: Element[], from: Element[], target: Element[]): Element[] {
	const fromById = new Map<Id, Element>();
	for (const e of from) fromById.set(e.id, e);
	const targetById = new Map<Id, Element>();
	for (const e of target) targetById.set(e.id, e);

	const result = current.slice();
	const index = new Map<Id, number>();
	result.forEach((e, i) => index.set(e.id, i));
	for (const [id, el] of targetById) {
		if (fromById.get(id) === el) continue;
		const at = index.get(id);
		if (at !== undefined) result[at] = el;
	}
	const gone = new Set<Id>();
	for (const id of fromById.keys()) if (!targetById.has(id)) gone.add(id);
	let out = gone.size > 0 ? result.filter((e) => !gone.has(e.id)) : result;

	// Elements the step removed come back right after whatever preceded them in the target state.
	const present = new Set(out.map((e) => e.id));
	for (let i = 0; i < target.length; i++) {
		const el = target[i]!;
		if (present.has(el.id) || fromById.has(el.id)) continue;
		let at = 0;
		for (let j = i - 1; j >= 0; j--) {
			const p = out.findIndex((e) => e.id === target[j]!.id);
			if (p >= 0) {
				at = p + 1;
				break;
			}
		}
		out = [...out.slice(0, at), el, ...out.slice(at)];
		present.add(el.id);
	}

	// A step that reordered elements gives those elements their target relative order, within the slots they occupy now.
	const common = target.filter((e) => fromById.has(e.id) && present.has(e.id));
	const before = from.filter((e) => targetById.has(e.id));
	if (common.length === before.length && common.some((e, i) => e.id !== before[i]!.id)) {
		const wanted = new Set(common.map((e) => e.id));
		const slots: number[] = [];
		out.forEach((e, i) => {
			if (wanted.has(e.id)) slots.push(i);
		});
		const byId = new Map(out.map((e) => [e.id, e] as const));
		out = out.slice();
		common.forEach((e, k) => {
			out[slots[k]!] = byId.get(e.id)!;
		});
	}
	return out;
}
