import { describe, expect, test } from "bun:test";
import { createScene, type Asset, type Element } from "@opal/canvas-model";
import {
	RoomState,
	applyDelta,
	applyRemote,
	denied,
	emptyLive,
	parseClientMsg,
	parseLive,
	parseServerMsg,
} from "../src";
import { rng } from "./sim";

const el = (id: string, x = 0, version = 1): Element =>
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

function room(...els: Element[]): RoomState {
	const scene = createScene();
	scene.elements = els;
	return new RoomState(scene, emptyLive());
}

describe("RoomState.applyOps", () => {
	test("a newer edit is stored and broadcast; the stored version is max(incoming, stored + 1)", () => {
		const r = room(el("a", 0, 3));
		const hit = r.applyOps("c1", { elements: [el("a", 5, 4)], removed: [] });
		expect(hit.correction).toBeNull();
		expect(hit.broadcast?.elements[0]).toMatchObject({ id: "a", x: 5, version: 4 });
		// Concurrent edit from the same base version: accepted (last writer wins) with a version above the stored one.
		const tie = r.applyOps("c2", { elements: [el("a", 9, 4)], removed: [] });
		expect(tie.broadcast?.elements[0]).toMatchObject({ x: 9, version: 5 });
		expect(r.elements.get("a")).toMatchObject({ x: 9, version: 5 });
	});

	test("a stale edit is refused and the author gets the stored element back, nobody else hears of it", () => {
		const r = room(el("a", 7, 6));
		const res = r.applyOps("late", { elements: [el("a", 1, 2)], removed: [] });
		expect(res.broadcast).toBeNull();
		expect(res.correction).toMatchObject({
			t: "ops",
			correction: true,
			elements: [{ id: "a", x: 7, version: 6 }],
			removed: [],
		});
		expect(r.elements.get("a")?.x).toBe(7);
	});

	test("removal leaves a tombstone: a stale edit cannot resurrect, a newer one (undo) can", () => {
		const r = room(el("a", 0, 3));
		const gone = r.applyOps("c1", { elements: [], removed: ["a"] });
		expect(gone.broadcast?.removed).toEqual(["a"]);
		expect(r.elements.has("a")).toBe(false);
		const stale = r.applyOps("c2", { elements: [el("a", 1, 3)], removed: [] });
		expect(stale.correction?.removed).toEqual(["a"]);
		expect(r.elements.has("a")).toBe(false);
		const back = r.applyOps("c2", { elements: [el("a", 1, 5)], removed: [] });
		expect(back.broadcast?.elements[0]?.id).toBe("a");
		expect(r.elements.has("a")).toBe(true);
	});

	test("removing something already gone is answered to the author only", () => {
		const r = room();
		const res = r.applyOps("c1", { elements: [], removed: ["ghost"] });
		expect(res.broadcast).toBeNull();
		expect(res.correction?.removed).toEqual(["ghost"]);
	});

	test("new elements append and say what they follow; order replaces the z-order, unknown ids dropped, unlisted appended", () => {
		const r = room(el("a"), el("b"));
		const add = r.applyOps("c1", { elements: [el("c"), el("d")], removed: [] });
		expect(add.broadcast?.after).toEqual({ c: "b", d: "c" });
		expect([...r.elements.keys()]).toEqual(["a", "b", "c", "d"]);
		const ord = r.applyOps("c1", { elements: [], removed: [], order: ["d", "nope", "a"] });
		expect(ord.broadcast?.order).toEqual(["d", "a", "b", "c"]);
		const same = r.applyOps("c1", { elements: [], removed: [], order: ["d", "a", "b", "c"] });
		expect(same.broadcast).toBeNull();
	});

	test("an element failing the check is refused with a correction and reported", () => {
		const r = room(el("a", 1, 1));
		const res = r.applyOps("c1", { elements: [el("a", 2, 2), el("b", 0, 1)], removed: [] }, (e) =>
			e.id === "a" ? "x is wrong" : null,
		);
		expect(res.problems).toEqual(["x is wrong"]);
		expect(res.correction?.elements.map((e) => e.id)).toEqual(["a"]);
		expect(res.broadcast?.elements.map((e) => e.id)).toEqual(["b"]);
		expect(r.elements.get("a")?.x).toBe(1);
	});

	test("tombstones persist through live state and are pruned after the ttl", () => {
		const r = room(el("a", 0, 3));
		r.applyOps("c", { elements: [], removed: ["a"] }, undefined, 1000);
		const again = new RoomState(createScene(), parseLive(JSON.stringify(r.toLive())));
		expect(again.applyOps("c", { elements: [el("a", 0, 2)], removed: [] }).correction?.removed).toEqual(["a"]);
		expect(r.prune(1000 + 29 * 86_400_000)).toBe(0);
		expect(r.prune(1000 + 31 * 86_400_000)).toBe(1);
		expect(r.tombstoneCount()).toBe(0);
	});

	test("replaceScene (REST write) bumps changed versions, tombstones missing elements and follows the incoming order", () => {
		const r = room(el("a", 0, 5), el("b", 0, 2));
		const incoming = createScene();
		incoming.elements = [el("c", 0, 1), el("a", 50, 1)];
		const out = r.replaceScene(incoming);
		expect(out.ops?.by).toBeNull();
		expect(out.ops?.removed).toEqual(["b"]);
		expect(r.elements.get("a")).toMatchObject({ x: 50, version: 6 });
		expect([...r.elements.keys()]).toEqual(["c", "a"]);
	});

	test("replaceScene reports the assets the incoming scene dropped", () => {
		const start = createScene();
		start.assets = {
			keep: {
				id: "keep",
				mime: "image/png",
				src: "/api/boards/AAAAAAAAAAAAAAAA/assets/" + "a".repeat(64),
				hash: "a".repeat(64),
				width: 1,
				height: 1,
			},
			gone: {
				id: "gone",
				mime: "image/png",
				src: "/api/boards/AAAAAAAAAAAAAAAA/assets/" + "b".repeat(64),
				hash: "b".repeat(64),
				width: 1,
				height: 1,
			},
		};
		const r = new RoomState(start);
		const out = r.replaceScene({ ...start, assets: { keep: start.assets.keep! } });
		expect(out.removedAssets).toEqual(["gone"]);
		expect(out.assets).toBeNull();
		expect(Object.keys(r.toScene().assets)).toEqual(["keep"]);
	});
});

describe("messages", () => {
	test("viewers may send presence but not ops, settings, assets, spotlight or present", () => {
		const ops = parseClientMsg({ t: "ops", elements: [], removed: [] });
		const presence = parseClientMsg({
			t: "presence",
			cursor: [1, 2],
			selection: [],
			viewport: { x: 0, y: 0, zoom: 1 },
		});
		if (!ops.ok || !presence.ok) throw new Error("parse failed");
		expect(denied("viewer", ops.msg)).toMatchObject({ t: "error", code: "forbidden" });
		expect(denied("viewer", presence.msg)).toBeNull();
		expect(denied("editor", ops.msg)).toBeNull();
		for (const raw of [
			{ t: "spotlight", on: true },
			{ t: "present", frameId: null, step: 0 },
			{ t: "assets", assets: {} },
			{ t: "settings", settings: { background: "#fff", grid: null } },
		]) {
			const parsed = parseClientMsg(raw);
			if (!parsed.ok) throw new Error(`parse ${raw.t}`);
			expect(denied("viewer", parsed.msg)?.code).toBe("forbidden");
		}
	});

	test("malformed messages are rejected with a code", () => {
		expect(parseClientMsg({ t: "ops", elements: [{ id: "a", version: 1.5, type: "shape" }], removed: [] }).ok).toBe(
			false,
		);
		expect(
			parseClientMsg({ t: "ops", elements: Array.from({ length: 2001 }, (_, i) => el(`e${i}`)), removed: [] }),
		).toMatchObject({ ok: false, code: "too_large" });
		expect(parseClientMsg({ t: "hello", clientId: "bad id", color: "#00ff00" }).ok).toBe(false);
		expect(
			parseClientMsg({ t: "presence", cursor: [Number.NaN, 1], selection: [], viewport: { x: 0, y: 0, zoom: 1 } }).ok,
		).toBe(false);
		expect(
			parseClientMsg({
				t: "presence",
				cursor: null,
				selection: [],
				viewport: { x: 0, y: 0, zoom: 1 },
				laser: Array.from({ length: 65 }, () => [0, 0]),
			}).ok,
		).toBe(false);
		expect(parseClientMsg({ t: "nope" }).ok).toBe(false);
		expect(parseClientMsg("x").ok).toBe(false);
	});
});

describe("applyRemote", () => {
	test("replaces in place, inserts after the named predecessor, removes, and reorders", () => {
		const base = [el("a"), el("b"), el("c")];
		const out = applyRemote(base, { elements: [el("b", 9, 2), el("n")], removed: ["c"], after: { n: "a" } });
		expect(out.map((e) => e.id)).toEqual(["a", "n", "b"]);
		expect(out.find((e) => e.id === "b")?.x).toBe(9);
		expect(applyRemote(base, { elements: [], removed: [], order: ["c", "a"] }).map((e) => e.id)).toEqual([
			"c",
			"a",
			"b",
		]);
		expect(applyRemote(base, { elements: [], removed: [] })).toBe(base);
	});
});

describe("RoomState.changesSince and applyDelta", () => {
	const asset = (id: string): Asset => ({ id, mime: "image/svg+xml", data: "<svg/>", width: 1, height: 1 });

	test("applying the journal to any earlier snapshot of the room gives its current scene (random edits, removals, undo, reorders, settings, assets, REST replaces)", () => {
		let answered = 0;
		let refused = 0;
		for (let seed = 1; seed <= 80; seed++) {
			const rand = rng(seed);
			const start = createScene();
			start.elements = [el("a"), el("b"), el("c"), el("d")];
			// Every third room keeps a tiny journal so trimming is exercised too.
			const r = new RoomState(start, emptyLive(), seed % 3 === 0 ? 10 : undefined);
			const snaps = [{ scene: r.toScene(), seq: r.seq }];
			const gone: Element[] = [];
			for (let step = 0; step < 150; step++) {
				const live = [...r.elements.values()];
				const target = live[Math.floor(rand() * live.length)];
				const roll = rand();
				if (roll < 0.3 && target)
					r.applyOps("c", { elements: [{ ...target, x: step, version: target.version + 1 } as Element], removed: [] });
				else if (roll < 0.45) r.applyOps("c", { elements: [el(`n${step}`)], removed: [] });
				else if (roll < 0.55 && target) {
					gone.push(target);
					r.applyOps("c", { elements: [], removed: [target.id] });
				} else if (roll < 0.62 && gone.length > 0) {
					const back = gone.pop() as Element;
					r.applyOps("c", { elements: [{ ...back, version: back.version + 5 }], removed: [] });
				} else if (roll < 0.72 && live.length > 1) {
					const order = live.map((e) => e.id);
					for (let i = order.length - 1; i > 0; i--) {
						const j = Math.floor(rand() * (i + 1));
						[order[i], order[j]] = [order[j] as string, order[i] as string];
					}
					r.applyOps("c", { elements: [], removed: [], order });
				} else if (roll < 0.78) r.setSettings({ background: `#${step}`, grid: null }, undefined);
				else if (roll < 0.83) r.setSettings(undefined, rand() < 0.3 ? null : { slides: [{ frameId: `f${step}` }] });
				else if (roll < 0.88) r.mergeAssets({ [`as${step}`]: asset(`as${step}`) });
				else if (roll < 0.9) {
					const cur = r.toScene();
					r.replaceScene({
						...cur,
						elements: cur.elements.filter(() => rand() < 0.8),
						assets: rand() < 0.5 ? cur.assets : {},
					});
				}
				if (rand() < 0.1) snaps.push({ scene: r.toScene(), seq: r.seq });
			}
			const now = r.toScene();
			expect(r.changesSince(r.seq)).toEqual({ elements: [], removed: [] });
			for (const snap of snaps) {
				const delta = r.changesSince(snap.seq);
				if (!delta) {
					refused++;
					continue;
				}
				answered++;
				try {
					expect(applyDelta(snap.scene, { since: 1, ...delta })).toEqual(now);
				} catch (err) {
					throw new Error(`seed ${seed}, snapshot at seq ${snap.seq}: ${(err as Error).message.slice(0, 200)}`);
				}
			}
		}
		expect(answered).toBeGreaterThan(100);
		expect(refused).toBeGreaterThan(0);
	});

	test("changes that alter nothing (stale edit, same settings, assets already held) do not advance seq", () => {
		const r = room(el("a", 0, 5));
		r.applyOps("c", { elements: [el("a", 1, 2)], removed: [] });
		r.applyOps("c", { elements: [], removed: ["ghost"] });
		r.setSettings({ ...r.settings }, undefined);
		r.mergeAssets({});
		expect(r.seq).toBe(0);
		r.applyOps("c", { elements: [el("a", 1, 6)], removed: [] });
		expect(r.seq).toBe(1);
	});

	test("a seq the room never reached, or a fractional one, is not answered", () => {
		const r = room(el("a"));
		r.applyOps("c", { elements: [el("a", 1, 2)], removed: [] });
		expect(r.changesSince(r.seq + 1)).toBeNull();
		expect(r.changesSince(0.5)).toBeNull();
		expect(r.changesSince(0)?.elements.map((e) => e.id)).toEqual(["a"]);
	});

	test("past its limit the journal forgets the oldest ids and only answers for points after what it forgot", () => {
		const r = new RoomState(createScene(), emptyLive(), 10);
		for (let i = 0; i < 30; i++) r.applyOps("c", { elements: [el(`e${i}`)], removed: [] });
		expect(r.changesSince(0)).toBeNull();
		const recent = r.changesSince(r.seq - 3);
		expect(recent?.elements.map((e) => e.id)).toEqual(["e27", "e28", "e29"]);
		expect(recent?.order).toHaveLength(30);
	});

	test("dropping an asset (REST replace) is not expressible: earlier points get the whole scene, later ones still work", () => {
		const start = createScene();
		start.assets = { img: asset("img") };
		const r = new RoomState(start, emptyLive());
		const before = r.seq;
		r.replaceScene(createScene());
		expect(r.changesSince(before)).toBeNull();
		r.applyOps("c", { elements: [el("a")], removed: [] });
		expect(r.changesSince(r.seq - 1)?.elements.map((e) => e.id)).toEqual(["a"]);
	});

	test("a delta carries the order only when an element was added or moved, and settings, deck and assets only when they changed", () => {
		const r = room(el("a"), el("b"));
		const since = r.seq;
		r.applyOps("c", { elements: [el("a", 3, 2)], removed: ["b"] });
		expect(r.changesSince(since)).toEqual({ elements: [expect.objectContaining({ id: "a", x: 3 })], removed: ["b"] });
		r.setSettings({ background: "#101010", grid: null }, null);
		r.setSettings(undefined, { slides: [{ frameId: "a" }] });
		r.mergeAssets({ img: asset("img") });
		const delta = r.changesSince(since);
		expect(delta).toMatchObject({
			settings: { background: "#101010" },
			presentation: { slides: [{ frameId: "a" }] },
			assets: { img: { id: "img" } },
		});
		expect(delta?.order).toBeUndefined();
		r.applyOps("c", { elements: [], removed: [], order: ["a"] });
		expect(r.changesSince(since)?.order).toBeUndefined();
		r.applyOps("c", { elements: [el("z")], removed: [] });
		expect(r.changesSince(since)?.order).toEqual(["a", "z"]);
	});

	test("applyDelta keeps base order for changed elements, drops removed ones, clears a deck with null and leaves the base untouched", () => {
		const base = createScene();
		base.elements = [el("a"), el("b"), el("c")];
		base.presentation = { slides: [{ frameId: "a" }] };
		const out = applyDelta(base, { since: 4, elements: [el("b", 9, 2)], removed: ["c"], presentation: null });
		expect(out.elements.map((e) => e.id)).toEqual(["a", "b"]);
		expect(out.elements[1]?.x).toBe(9);
		expect(out.presentation).toBeUndefined();
		expect(base.elements).toHaveLength(3);
		expect(base.presentation).toBeDefined();
		expect(applyDelta(base, { since: 4, elements: [], removed: [] })).toEqual(base);
	});
});

describe("join messages", () => {
	const hello = { t: "hello", clientId: "c1", color: "#1971c2" };

	test("hello.have is kept when it names a positive integer revision and ignored (not refused) otherwise", () => {
		expect(parseClientMsg({ ...hello, have: { rev: 7 } })).toMatchObject({ ok: true, msg: { have: { rev: 7 } } });
		for (const have of [{ rev: 0 }, { rev: -1 }, { rev: 1.5 }, { rev: "7" }, { rev: null }, {}, "7", 7, null, []]) {
			const parsed = parseClientMsg({ ...hello, have });
			expect(parsed.ok).toBe(true);
			if (parsed.ok) expect("have" in parsed.msg).toBe(false);
		}
	});

	test("a welcome is accepted with a scene or with a delta, not with neither or with a malformed delta", () => {
		const base = { t: "welcome", clientId: "c1", role: "editor", rev: 3, peers: [], spotlight: null };
		expect(parseServerMsg({ ...base, scene: createScene() })).not.toBeNull();
		expect(parseServerMsg({ ...base, delta: { since: 3, elements: [], removed: [] } })).not.toBeNull();
		expect(parseServerMsg(base)).toBeNull();
		expect(parseServerMsg({ ...base, delta: { since: "3", elements: [], removed: [] } })).toBeNull();
		expect(parseServerMsg({ ...base, delta: { since: 3, elements: [] } })).toBeNull();
	});
});
