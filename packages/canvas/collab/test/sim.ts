import { createScene, type Element, type Scene } from "@opal/canvas-model";
import { RoomState, SyncClient, applyRemote, type ClientOpsMsg, type RemoteUpdate } from "../src";

export const el = (id: string, x = 0, version = 1): Element =>
	({
		id,
		type: "shape",
		kind: "rectangle",
		x,
		y: 0,
		w: 10,
		h: 10,
		angle: 0,
		style: {},
		groupIds: [],
		locked: false,
		version,
	}) as unknown as Element;

export function rng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** A simulated network: FIFO per channel (like a socket), random latency, deterministic delivery order. */
export class Net {
	now = 0;
	private seq = 0;
	private readonly queue: { at: number; seq: number; fn: () => void }[] = [];
	private readonly last = new Map<string, number>();
	constructor(private readonly rand: () => number) {}

	send(channel: string, fn: () => void): void {
		const at = Math.max(this.now + Math.floor(this.rand() * 40), (this.last.get(channel) ?? 0) + 1);
		this.last.set(channel, at);
		this.queue.push({ at, seq: this.seq++, fn });
	}

	/** Deliver everything due by `until`. */
	run(until: number): void {
		for (;;) {
			let best = -1;
			for (let i = 0; i < this.queue.length; i++) {
				const q = this.queue[i]!;
				if (
					q.at <= until &&
					(best < 0 || q.at < this.queue[best]!.at || (q.at === this.queue[best]!.at && q.seq < this.queue[best]!.seq))
				)
					best = i;
			}
			if (best < 0) break;
			const [q] = this.queue.splice(best, 1);
			this.now = Math.max(this.now, q!.at);
			q!.fn();
		}
		this.now = Math.max(this.now, until);
	}

	get pending(): number {
		return this.queue.length;
	}
}

export class SimServer {
	readonly room: RoomState;
	readonly clients = new Map<string, SimClient>();
	constructor(
		scene: Scene,
		private readonly net: Net,
	) {
		this.room = new RoomState(scene);
	}

	receive(from: string, ops: ClientOpsMsg): void {
		const r = this.room.applyOps(from, ops);
		if (r.broadcast)
			for (const c of this.clients.values()) this.net.send(`s2c:${c.id}`, () => c.sync.receive(r.broadcast!));
		if (r.correction) {
			const c = this.clients.get(from)!;
			this.net.send(`s2c:${from}`, () => c.sync.receive(r.correction!));
		}
	}
}

export class SimClient {
	elements: Element[] = [];
	readonly busy = new Set<string>();
	readonly sync: SyncClient;
	readonly graveyard: Element[] = [];
	private counter = 0;

	constructor(
		readonly id: string,
		private readonly server: SimServer,
		private readonly net: Net,
	) {
		this.sync = new SyncClient(id, {
			elements: () => this.elements,
			apply: (u: RemoteUpdate) => {
				this.elements = applyRemote(this.elements, u);
			},
			send: (msg) => this.net.send(`c2s:${this.id}`, () => this.server.receive(this.id, msg)),
			busy: (elId) => this.busy.has(elId),
		});
	}

	join(): void {
		this.server.clients.set(this.id, this);
		this.sync.resync(this.server.room.toScene(), "initial");
	}

	edit(rand: () => number): void {
		if (this.elements.length === 0) return;
		const target = this.elements[Math.floor(rand() * this.elements.length)]!;
		const next = { ...target, x: target.x + 1 + Math.floor(rand() * 5), version: target.version + 1 } as Element;
		this.elements = this.elements.map((e) => (e === target ? next : e));
	}

	add(): void {
		this.elements = [...this.elements, el(`${this.id}-${this.counter++}`, 0, 1)];
	}

	remove(rand: () => number): void {
		if (this.elements.length === 0) return;
		const target = this.elements[Math.floor(rand() * this.elements.length)]!;
		this.graveyard.push(target);
		this.elements = this.elements.filter((e) => e !== target);
	}

	/** Undo of a removal: the element comes back with the version it had before it was removed. */
	resurrect(rand: () => number): void {
		const back = this.graveyard.splice(Math.floor(rand() * this.graveyard.length), 1)[0];
		if (!back || this.elements.some((e) => e.id === back.id)) return;
		const at = Math.floor(rand() * (this.elements.length + 1));
		this.elements = [...this.elements.slice(0, at), back, ...this.elements.slice(at)];
	}

	reorder(rand: () => number): void {
		if (this.elements.length < 2) return;
		const list = [...this.elements];
		const from = Math.floor(rand() * list.length);
		const [moved] = list.splice(from, 1);
		list.splice(Math.floor(rand() * (list.length + 1)), 0, moved!);
		this.elements = list;
	}
}

export interface Sim {
	server: SimServer;
	all: SimClient[];
	net: Net;
}

export function simulate(seed: number, clients: number, steps: number): Sim {
	const rand = rng(seed);
	const net = new Net(rand);
	const seedScene = createScene();
	seedScene.elements = [el("seed-a"), el("seed-b"), el("seed-c")];
	const server = new SimServer(seedScene, net);
	const all: SimClient[] = [];
	for (let i = 0; i < clients; i++) {
		const c = new SimClient(`c${i}`, server, net);
		all.push(c);
		c.join();
	}
	for (let s = 0; s < steps; s++) {
		const c = all[Math.floor(rand() * all.length)]!;
		const roll = rand();
		if (roll < 0.35) c.edit(rand);
		else if (roll < 0.5) c.add();
		else if (roll < 0.6) c.remove(rand);
		else if (roll < 0.68) c.resurrect(rand);
		else if (roll < 0.78) c.reorder(rand);
		else if (roll < 0.86 && c.elements.length > 0) {
			const id = c.elements[Math.floor(rand() * c.elements.length)]!.id;
			if (c.busy.has(id)) c.busy.delete(id);
			else c.busy.add(id);
		}
		// Throttled flush: not after every change, and clients hear from the server in between.
		if (rand() < 0.5) c.sync.localChanged();
		if (rand() < 0.6) net.run(net.now + Math.floor(rand() * 30));
	}
	return { server, all, net };
}

/** End the gestures, flush and deliver until nothing is in flight. */
export function settle(all: SimClient[], net: Net): void {
	for (const c of all) c.busy.clear();
	for (let round = 0; round < 50; round++) {
		for (const c of all) c.sync.localChanged();
		net.run(net.now + 10_000);
		if (net.pending === 0 && all.every((c) => c.sync.pendingCount === 0 && c.sync.heldCount === 0)) {
			let quiet = true;
			for (const c of all) if (c.sync.flush()) quiet = false;
			if (quiet) return;
		}
	}
	throw new Error("did not settle");
}
