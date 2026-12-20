import { describe, expect, test } from "bun:test";
import { createScene, type Element } from "@opal/canvas-model";
import { applyDelta } from "../src";
import { el, Net, rng, settle, SimClient, SimServer, simulate } from "./sim";

describe("convergence", () => {
	test("N clients with random concurrent edits, removals, undo-of-removal and reorders converge to the server scene", () => {
		const seeds = Number(process.env.CONVERGENCE_SEEDS ?? 120);
		for (let seed = 1; seed <= seeds; seed++) {
			const clients = 2 + (seed % 4);
			const { server, all, net } = simulate(seed, clients, 300);
			settle(all, net);
			const want = server.room.toScene().elements;
			for (const c of all) {
				try {
					expect(c.elements).toEqual(want);
				} catch (err) {
					throw new Error(`seed ${seed} (${clients} clients), client ${c.id}: ${(err as Error).message.slice(0, 120)}`);
				}
			}
		}
	});

	test("a client that edits while the server is far behind still converges", () => {
		const rand = rng(99);
		const net = new Net(rand);
		const server = new SimServer(createScene(), net);
		const a = new SimClient("a", server, net);
		const b = new SimClient("b", server, net);
		a.join();
		b.join();
		a.add();
		a.sync.localChanged();
		net.run(1000);
		for (let i = 0; i < 20; i++) {
			a.edit(rand);
			a.sync.localChanged();
			b.edit(rand);
			b.sync.localChanged();
		}
		settle([a, b], net);
		expect(a.elements).toEqual(server.room.toScene().elements);
		expect(b.elements).toEqual(server.room.toScene().elements);
	});

	test("a reconnecting client keeps its offline edits and takes everyone else's", () => {
		const rand = rng(7);
		const net = new Net(rand);
		const server = new SimServer(createScene(), net);
		const a = new SimClient("a", server, net);
		const b = new SimClient("b", server, net);
		a.join();
		b.join();
		a.add();
		a.add();
		a.sync.localChanged();
		settle([a, b], net);
		// b goes offline: its socket is gone (in-flight messages lost) while it edits and a edits too.
		b.edit(rand);
		b.add();
		a.edit(rand);
		a.add();
		a.sync.localChanged();
		net.run(net.now + 10_000);
		b.sync.resync(server.room.toScene(), "reconnect");
		settle([a, b], net);
		const scene = server.room.toScene().elements;
		expect(a.elements).toEqual(scene);
		expect(b.elements).toEqual(scene);
		expect(scene.some((e) => e.id === "b-0")).toBe(true);
	});

	test("remote changes to an element the user is still dragging wait until the gesture ends", () => {
		const net = new Net(rng(3));
		const seedScene = createScene();
		seedScene.elements = [el("x", 0, 1)];
		const server = new SimServer(seedScene, net);
		const a = new SimClient("a", server, net);
		const b = new SimClient("b", server, net);
		a.join();
		b.join();
		a.busy.add("x");
		b.elements = b.elements.map((e) => ({ ...e, x: 500, version: 2 }) as Element);
		b.sync.localChanged();
		net.run(net.now + 1000);
		expect(a.elements[0]!.x).toBe(0);
		expect(a.sync.heldCount).toBe(1);
		a.busy.clear();
		a.sync.localChanged();
		expect(a.elements[0]!.x).toBe(500);
	});

	test("undo of a removal brings the element back for everyone", () => {
		const net = new Net(rng(5));
		const seedScene = createScene();
		seedScene.elements = [el("x", 0, 4)];
		const server = new SimServer(seedScene, net);
		const a = new SimClient("a", server, net);
		const b = new SimClient("b", server, net);
		a.join();
		b.join();
		const original = a.elements[0]!;
		a.elements = [];
		a.sync.localChanged();
		settle([a, b], net);
		expect(b.elements).toHaveLength(0);
		a.elements = [original];
		settle([a, b], net);
		expect(b.elements.map((e) => e.id)).toEqual(["x"]);
		expect(server.room.toScene().elements.map((e) => e.id)).toEqual(["x"]);
	});

	test("new elements from different clients land in the same z-order everywhere", () => {
		for (let seed = 1; seed <= 30; seed++) {
			const net = new Net(rng(seed));
			const server = new SimServer(createScene(), net);
			const all = [0, 1, 2].map((i) => new SimClient(`c${i}`, server, net));
			for (const c of all) c.join();
			for (let i = 0; i < 5; i++) {
				for (const c of all) {
					c.add();
					c.sync.localChanged();
				}
				net.run(net.now + 15);
			}
			settle(all, net);
			const want = server.room.toScene().elements.map((e) => e.id);
			for (const c of all) expect(c.elements.map((e) => e.id)).toEqual(want);
		}
	});
});

describe("joining from a REST copy plus the room's delta", () => {
	test("a client that joins from a stale copy and the journal's delta, possibly after editing it, converges with the editors around it", () => {
		for (let seed = 1; seed <= 60; seed++) {
			const rand = rng(seed);
			const net = new Net(rand);
			const start = createScene();
			start.elements = [el("s1"), el("s2"), el("s3")];
			const server = new SimServer(start, net);
			const all = [new SimClient("c0", server, net), new SimClient("c1", server, net)];
			for (const c of all) c.join();
			const act = (c: SimClient): void => {
				const roll = rand();
				if (roll < 0.4) c.edit(rand);
				else if (roll < 0.6) c.add();
				else if (roll < 0.7) c.remove(rand);
				else if (roll < 0.8) c.reorder(rand);
				c.sync.localChanged();
				if (rand() < 0.6) net.run(net.now + Math.floor(rand() * 30));
			};
			for (let s = 0; s < 40; s++) act(all[Math.floor(rand() * 2)] as SimClient);
			// The newcomer's REST copy is the room as of here; the room moves on before its socket is welcomed.
			const copy = server.room.toScene();
			const since = server.room.seq;
			for (let s = 0; s < 40; s++) act(all[Math.floor(rand() * 2)] as SimClient);

			const late = new SimClient("late", server, net);
			late.elements = copy.elements;
			if (rand() < 0.5) late.edit(rand);
			const delta = server.room.changesSince(since);
			if (!delta) throw new Error(`seed ${seed}: journal lost a point it should hold`);
			server.clients.set(late.id, late);
			late.sync.resync(applyDelta(copy, { since: 1, ...delta }), "initial");
			all.push(late);
			for (let s = 0; s < 80; s++) act(all[Math.floor(rand() * 3)] as SimClient);

			settle(all, net);
			const want = server.room.toScene().elements;
			for (const c of all) {
				try {
					expect(c.elements).toEqual(want);
				} catch (err) {
					throw new Error(`seed ${seed}, client ${c.id}: ${(err as Error).message.slice(0, 120)}`);
				}
			}
		}
	});
});
