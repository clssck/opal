import type { Element, Id, Scene } from "@opal/canvas-model";
import type { RemoteUpdate } from "./apply";
import { LIMITS, type ClientOpsMsg, type ServerOpsMsg } from "./protocol";

/** What the sync engine needs from the document it keeps in step with the room (the editor store, or a test list). */
export interface SyncHost {
	elements(): readonly Element[];
	/** Fold a server change into the document. Must not create undo entries and must apply synchronously. */
	apply(update: RemoteUpdate): void;
	send(msg: ClientOpsMsg): void;
	/** True while the local user is mid-gesture on this element (dragging, typing); remote changes to it wait. */
	busy?(id: Id): boolean;
}

export type Rebase = "initial" | "reconnect" | "discard";

/** Messages with more elements than this are split so one drag of a huge selection stays under the server limit. */
const BATCH = Math.min(500, LIMITS.opsElements);

/**
 * Client half of the convergence rule. It diffs the local element list against what the server is known to hold and
 * sends changes, and it applies server changes except to elements the local user is still changing:
 *
 * - an element with an unacknowledged edit (`inflight`) or an active gesture (`busy`) is held back; the server's
 *   newest version waits in `held` and is applied once the element is quiet (the ack for our own edit replaces it);
 * - every id we send is answered exactly once, either by an echo (`by === clientId`) or a correction, which decrements
 *   its in-flight count;
 * - outgoing versions are raised above the newest server version seen so a local edit made on top of a skipped remote
 *   change is not discarded as stale, and an element brought back after removal (undo) beats its tombstone.
 */
export class SyncClient {
	private baseline = new Map<Id, Element>();
	private baseOrder: Id[] = [];
	/** The room's z-order as far as server messages told us, including changes to elements held back from the document. */
	private serverOrder: Id[] = [];
	/** Ids of `serverOrder`, so asking whether the room already holds an element does not walk the list. */
	private serverIds = new Set<Id>();
	/** The element list the baseline was last made equal to; while the host still returns this array, nothing local changed. */
	private synced: readonly Element[] | null = null;
	private readonly known = new Map<Id, number>();
	private readonly inflight = new Map<Id, number>();
	/** Server changes waiting for their element to go quiet; `placed` = the room (re)inserted it, so its z-position must be replayed. */
	private readonly held = new Map<Id, { el: Element | null; placed: boolean }>();

	constructor(
		readonly clientId: string,
		private readonly host: SyncHost,
	) {}

	/** Edits sent and not yet answered. */
	get pendingCount(): number {
		let n = 0;
		for (const c of this.inflight.values()) n += c;
		return n;
	}

	/** Server changes waiting for their element to become quiet. */
	get heldCount(): number {
		return this.held.size;
	}

	private blocked(id: Id): boolean {
		return (this.inflight.get(id) ?? 0) > 0 || this.host.busy?.(id) === true;
	}

	/** Call after every local change (throttled) and when a gesture ends: sends the diff, then applies waiting server changes. */
	localChanged(): void {
		this.flush();
		this.release();
	}

	/** Send local changes since the last flush. Returns true when anything was sent. */
	flush(): boolean {
		const local = this.host.elements();
		if (local === this.synced) return false;
		const changed: Element[] = [];
		const removed: Id[] = [];
		let cur = this.baseOrder;
		let orderChanged = false;
		if (!this.scan(local, changed)) {
			const present = new Set<Id>();
			for (const el of local) present.add(el.id);
			for (const id of this.baseline.keys()) if (!present.has(id)) removed.push(id);

			cur = local.map((e) => e.id);
			const kept = this.baseOrder.filter((id) => present.has(id));
			const fresh = cur.filter((id) => !this.baseline.has(id));
			const expected = kept.concat(fresh);
			orderChanged = cur.length !== expected.length || cur.some((id, i) => id !== expected[i]);
		}

		if (changed.length === 0 && removed.length === 0 && !orderChanged) {
			this.synced = local;
			return false;
		}

		const outgoing: Element[] = [];
		for (const el of changed) {
			const had = this.baseline.has(el.id);
			const seen = this.known.get(el.id);
			let version = el.version;
			if (seen !== undefined) version = Math.max(version, had ? seen + 1 : seen + 2);
			outgoing.push(version === el.version ? el : { ...el, version });
			this.baseline.set(el.id, el);
			this.bump(el.id, 1);
		}
		for (const id of removed) {
			const prev = this.baseline.get(id);
			if (prev) this.known.set(id, Math.max(this.known.get(id) ?? 0, prev.version));
			this.baseline.delete(id);
			this.bump(id, 1);
		}
		this.baseOrder = cur;
		this.synced = local;

		let sentRemoved = false;
		for (let i = 0; i < Math.max(1, Math.ceil(outgoing.length / BATCH)); i++) {
			const last = (i + 1) * BATCH >= outgoing.length;
			const msg: ClientOpsMsg = {
				t: "ops",
				elements: outgoing.slice(i * BATCH, (i + 1) * BATCH),
				removed: last && !sentRemoved ? removed : [],
			};
			if (last) {
				sentRemoved = true;
				if (orderChanged) msg.order = cur;
			}
			this.host.send(msg);
		}
		return true;
	}

	/**
	 * Collects into `changed` the elements that are not the ones the server is known to hold. Returns true when the list
	 * has exactly the baseline's ids in the baseline's order, so nothing was added, removed or moved and a drag or an edit
	 * costs one pass without allocating.
	 */
	private scan(local: readonly Element[], changed: Element[]): boolean {
		let same = local.length === this.baseline.size && local.length === this.baseOrder.length;
		for (let i = 0; i < local.length; i++) {
			const el = local[i]!;
			const had = this.baseline.get(el.id);
			if (had !== el) changed.push(el);
			if (same && (had === undefined || this.baseOrder[i] !== el.id)) same = false;
		}
		return same;
	}

	private bump(id: Id, by: number): void {
		const n = (this.inflight.get(id) ?? 0) + by;
		if (n <= 0) this.inflight.delete(id);
		else this.inflight.set(id, n);
	}

	/** Handle an `ops` message from the server. */
	receive(msg: ServerOpsMsg): void {
		// Push whatever the user changed since the last flush first, so nothing local is overwritten unseen.
		this.flush();
		const ack = msg.correction === true || msg.by === this.clientId;
		if (ack) {
			for (const el of msg.elements) this.bump(el.id, -1);
			for (const id of msg.removed) this.bump(id, -1);
		}

		const elements: Element[] = [];
		const removed: Id[] = [];
		for (const el of msg.elements) {
			this.known.set(el.id, Math.max(this.known.get(el.id) ?? 0, el.version));
			if (this.blocked(el.id))
				this.held.set(el.id, {
					el,
					placed:
						(this.held.get(el.id)?.placed ?? false) || (msg.after !== undefined && Object.hasOwn(msg.after, el.id)),
				});
			else {
				this.held.delete(el.id);
				elements.push(el);
			}
		}
		for (const id of msg.removed) {
			this.known.set(id, (this.known.get(id) ?? 0) + 1);
			if (this.blocked(id)) this.held.set(id, { el: null, placed: false });
			else {
				this.held.delete(id);
				removed.push(id);
			}
		}
		this.trackOrder(msg);

		const update: RemoteUpdate = { elements, removed };
		if (msg.order) update.order = msg.order;
		if (msg.after) update.after = msg.after;
		this.fold(update);
		this.release();
	}

	/** Apply held server changes whose element is quiet now. */
	release(): void {
		if (this.held.size === 0) return;
		const elements: Element[] = [];
		const removed: Id[] = [];
		let replay = false;
		for (const [id, entry] of this.held) {
			if (this.blocked(id)) continue;
			this.held.delete(id);
			if (entry.el) {
				elements.push(entry.el);
				if (entry.placed) replay = true;
			} else removed.push(id);
		}
		if (elements.length === 0 && removed.length === 0) return;
		// Held elements missed their `after` hint: place them by the server's order instead.
		if (!replay && elements.length > 0) {
			const have = new Set(this.host.elements().map((e) => e.id));
			replay = elements.some((e) => !have.has(e.id));
		}
		this.fold(replay ? { elements, removed, order: this.serverOrder } : { elements, removed });
	}

	private trackOrder(msg: ServerOpsMsg): void {
		if (msg.removed.length > 0) {
			const gone = new Set(msg.removed);
			this.serverOrder = this.serverOrder.filter((id) => !gone.has(id));
			for (const id of gone) this.serverIds.delete(id);
		}
		for (const el of msg.elements) {
			const has = this.serverIds.has(el.id);
			const hint = msg.after && Object.hasOwn(msg.after, el.id) ? msg.after[el.id] : undefined;
			if (has && hint === undefined) continue;
			if (has) this.serverOrder.splice(this.serverOrder.indexOf(el.id), 1);
			const pred =
				hint === null ? -1 : hint === undefined ? this.serverOrder.length - 1 : this.serverOrder.indexOf(hint);
			this.serverOrder.splice(pred < 0 && hint !== null ? this.serverOrder.length : pred + 1, 0, el.id);
			this.serverIds.add(el.id);
		}
		if (msg.order) this.setServerOrder(msg.order.slice());
	}

	private setServerOrder(order: Id[]): void {
		this.serverOrder = order;
		this.serverIds = new Set(order);
	}

	private fold(update: RemoteUpdate): void {
		const before = this.host.elements();
		this.host.apply(update);
		const after = this.host.elements();
		if (before === after) return;
		// One pass over the new list finds the placed copies of the updated elements and whether the order moved.
		const placed = new Map<Id, Element>();
		for (const el of update.elements) placed.set(el.id, el);
		let orderSame = after.length === this.baseOrder.length;
		for (let i = 0; i < after.length; i++) {
			const el = after[i]!;
			if (placed.has(el.id)) placed.set(el.id, el);
			if (orderSame && this.baseOrder[i] !== el.id) orderSame = false;
		}
		for (const [id, el] of placed) if (!this.blocked(id)) this.baseline.set(id, el);
		for (const id of update.removed) if (!this.blocked(id)) this.baseline.delete(id);
		if (!orderSame) this.baseOrder = after.map((e) => e.id);
	}

	/**
	 * Reconcile with the scene in a `welcome`:
	 * - `initial`: first connection; local elements newer than the server's (or unknown to it) are kept and sent;
	 * - `reconnect`: keep what this client changed and has not seen answered; take the server's everything else;
	 * - `discard`: the server's scene wins outright (recovery after an error).
	 */
	resync(scene: Scene, mode: Rebase): void {
		this.synced = null;
		const local = this.host.elements();
		const server = new Map<Id, Element>();
		for (const el of scene.elements) server.set(el.id, el);
		const localIds = new Set(local.map((e) => e.id));

		const keep = new Set<Id>();
		const goneLocally = new Set<Id>();
		if (mode === "initial") {
			for (const el of local) {
				const s = server.get(el.id);
				if (!s || s.version < el.version) keep.add(el.id);
			}
		} else if (mode === "reconnect") {
			for (const el of local)
				if ((this.inflight.get(el.id) ?? 0) > 0 || this.baseline.get(el.id) !== el) keep.add(el.id);
			for (const id of server.keys()) {
				if (localIds.has(id)) continue;
				if ((this.inflight.get(id) ?? 0) > 0 || this.baseline.has(id)) goneLocally.add(id);
			}
		}

		const elements: Element[] = [];
		const localById = new Map<Id, Element>();
		for (const el of local) localById.set(el.id, el);
		for (const el of scene.elements) {
			if (keep.has(el.id) || goneLocally.has(el.id)) continue;
			const mine = localById.get(el.id);
			if (mine && mine.version === el.version) continue;
			elements.push(el);
		}
		const removed: Id[] = [];
		for (const el of local) if (!server.has(el.id) && !keep.has(el.id)) removed.push(el.id);

		for (const [id, el] of server) this.known.set(id, Math.max(this.known.get(id) ?? 0, el.version));
		this.setServerOrder(scene.elements.map((e) => e.id));
		this.inflight.clear();
		this.held.clear();
		this.host.apply({ elements, removed, order: scene.elements.map((e) => e.id) });

		const now = this.host.elements();
		const baseline = new Map<Id, Element>();
		for (const el of now) if (!keep.has(el.id)) baseline.set(el.id, el);
		for (const id of keep) {
			const s = server.get(id);
			if (s) baseline.set(id, s);
		}
		for (const id of goneLocally) {
			const s = server.get(id);
			if (s) baseline.set(id, s);
		}
		this.baseline = baseline;
		this.baseOrder = now.filter((e) => !keep.has(e.id)).map((e) => e.id);
		this.flush();
	}
}
