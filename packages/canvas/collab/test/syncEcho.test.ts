import { describe, expect, test } from "bun:test";
import { createScene, type Element } from "@opal/canvas-model";
import { applyRemote, SyncClient, type ClientOpsMsg, type RemoteUpdate, type ServerOpsMsg } from "../src";
import { el } from "./sim";

function setup(ids: string[], busy = new Set<string>()) {
	const sent: ClientOpsMsg[] = [];
	const applied: RemoteUpdate[] = [];
	const host = {
		elements: [] as Element[],
	};
	const sync = new SyncClient("me", {
		elements: () => host.elements,
		apply: (u) => {
			applied.push(u);
			host.elements = applyRemote(host.elements, u);
		},
		send: (m) => sent.push(m),
		busy: (id) => busy.has(id),
	});
	const scene = createScene();
	scene.elements = ids.map((id) => el(id));
	sync.resync(scene, "initial");
	const ops = (m: Partial<ServerOpsMsg>): ServerOpsMsg => ({ t: "ops", elements: [], removed: [], by: "other", ...m });
	return { sync, host, sent, applied, ops };
}

describe("SyncClient echoes", () => {
	test("local edits made after an acknowledged flush are still sent, by the next flush and by an incoming message", () => {
		const { sync, host, sent, ops } = setup(["a", "b"]);
		host.elements = host.elements.map((e) => (e.id === "a" ? ({ ...e, x: 5, version: 2 } as Element) : e));
		sync.localChanged();
		expect(sent).toHaveLength(1);
		sync.receive(ops({ by: "me", elements: [host.elements[0]!] }));
		expect(sync.pendingCount).toBe(0);
		expect(sync.flush()).toBe(false);

		host.elements = host.elements.map((e) => (e.id === "b" ? ({ ...e, x: 9, version: 2 } as Element) : e));
		sync.localChanged();
		expect(sent).toHaveLength(2);
		expect(sent[1]!.elements.map((e) => e.id)).toEqual(["b"]);

		sync.receive(ops({ by: "me", elements: [host.elements[1]!] }));
		host.elements = host.elements.map((e) => (e.id === "a" ? ({ ...e, x: 6, version: 3 } as Element) : e));
		sync.receive(ops({ elements: [el("zz", 0, 1)], after: { zz: "b" } }));
		expect(sent).toHaveLength(3);
		expect(sent[2]!.elements.map((e) => [e.id, e.x])).toEqual([["a", 6]]);
	});

	test("a removed element that comes back is placed by its hint, not by a stale position", () => {
		const busy = new Set<string>();
		const { sync, host, applied, ops } = setup(["a", "b", "c"], busy);
		busy.add("c");
		sync.receive(ops({ elements: [el("c", 4, 2)], after: { c: "b" } }));
		expect(sync.heldCount).toBe(1);
		sync.receive(ops({ removed: ["a"] }));
		sync.receive(ops({ elements: [el("a", 0, 3)], after: { a: null } }));
		busy.clear();
		const before = applied.length;
		sync.localChanged();
		expect(applied.length).toBe(before + 1);
		expect(applied.at(-1)!.order).toEqual(["a", "b", "c"]);
		expect(host.elements.map((e) => e.id)).toEqual(["a", "b", "c"]);
	});

	test("an element the room already holds keeps its place when it is echoed without a hint", () => {
		const busy = new Set<string>();
		const { sync, applied, ops } = setup(["a", "b", "c"], busy);
		busy.add("a");
		sync.receive(ops({ elements: [el("c", 1, 2), el("a", 1, 2)], after: { a: "b" } }));
		sync.receive(ops({ elements: [el("b", 1, 2)] }));
		busy.clear();
		sync.localChanged();
		expect(applied.at(-1)!.order).toEqual(["b", "a", "c"]);
	});
});
