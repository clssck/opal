/**
 * The derived sections of a `.mewdraw` file: `graph` (what comes before and after what), `layout` (alignment and
 * spatial relations) and `meaning` (the text the drawing carries and what it is attached to). They are computed
 * from the elements on every export and ignored on import.
 */
import { elementBounds, type Box, type ConnectorElement, type Element, type Id, type Scene } from "@opal/canvas-model";
import { CARDINALITY_HEADS, POINTING_HEADS, textOf, type Rounder } from "./shared";

export type Direction = "forward" | "backward" | "both" | "none" | "relation";

/** Which way a connector reads, from its arrowheads. */
export function directionOf(c: ConnectorElement): Direction {
	if (CARDINALITY_HEADS.includes(c.startHead) || CARDINALITY_HEADS.includes(c.endHead)) return "relation";
	const start = POINTING_HEADS.includes(c.startHead);
	const end = POINTING_HEADS.includes(c.endHead);
	if (start && end) return "both";
	if (end) return "forward";
	return start ? "backward" : "none";
}

/** A comment thread of the board, as the server stores it. Comments live beside the scene, not in it. */
export interface BoardComment {
	id: string;
	thread: string;
	author: string;
	body: string;
	resolved?: boolean;
	/** Pinned to an element (offset from its top-left) or to a canvas position. */
	anchor?: { elementId: Id; dx: number; dy: number } | { x: number; y: number } | null;
}

export type Dict = Record<string, unknown>;

interface Edge {
	connector: ConnectorElement;
	/** Source and target of the arrow, or the two ends of a link without direction. */
	a: Id;
	b: Id;
	directed: boolean;
}

/** Notes and labels attach to the nearest node within this many units. */
const NEAR = 80;
const ALIGN_TOLERANCE = 4;
const LIST_CAP = 200;

const isNote = (el: Element): boolean => el.type === "shape" && el.shape === "note";

function centreOf(b: Box): [number, number] {
	return [b.x + b.w / 2, b.y + b.h / 2];
}

/** Edge-to-edge distance of two boxes; 0 when they touch or overlap. */
function gapBetween(a: Box, b: Box): number {
	const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
	const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
	return Math.hypot(dx, dy);
}

const contains = (outer: Box, inner: Box): boolean =>
	inner.x >= outer.x - 0.5 &&
	inner.y >= outer.y - 0.5 &&
	inner.x + inner.w <= outer.x + outer.w + 0.5 &&
	inner.y + inner.h <= outer.y + outer.h + 0.5;

function sectionOf(el: Element): "box" | "frame" | "linear" {
	if (el.type === "frame") return "frame";
	return el.type === "connector" || el.type === "freedraw" ? "linear" : "box";
}

/** Strongly connected components (Tarjan), iteratively so long chains cannot overflow the stack. */
function components(nodes: readonly Id[], out: ReadonlyMap<Id, Id[]>): Id[][] {
	const index = new Map<Id, number>();
	const low = new Map<Id, number>();
	const onStack = new Set<Id>();
	const stack: Id[] = [];
	const result: Id[][] = [];
	let counter = 0;
	for (const root of nodes) {
		if (index.has(root)) continue;
		const work: { id: Id; i: number }[] = [{ id: root, i: 0 }];
		index.set(root, counter);
		low.set(root, counter++);
		stack.push(root);
		onStack.add(root);
		while (work.length > 0) {
			const top = work[work.length - 1]!;
			const next = out.get(top.id) ?? [];
			if (top.i < next.length) {
				const w = next[top.i++]!;
				if (!index.has(w)) {
					index.set(w, counter);
					low.set(w, counter++);
					stack.push(w);
					onStack.add(w);
					work.push({ id: w, i: 0 });
				} else if (onStack.has(w)) low.set(top.id, Math.min(low.get(top.id)!, index.get(w)!));
			} else {
				work.pop();
				const parent = work[work.length - 1];
				if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(top.id)!));
				if (low.get(top.id) === index.get(top.id)) {
					const comp: Id[] = [];
					for (;;) {
						const w = stack.pop()!;
						onStack.delete(w);
						comp.push(w);
						if (w === top.id) break;
					}
					result.push(comp);
				}
			}
		}
	}
	return result;
}

/** One closed walk through `comp` starting at `start`, found breadth first so it is the shortest. */
function exampleCycle(start: Id, comp: ReadonlySet<Id>, out: ReadonlyMap<Id, Id[]>): Id[] {
	const prev = new Map<Id, Id>();
	const queue: Id[] = [start];
	for (let head = 0; head < queue.length; head++) {
		const id = queue[head]!;
		for (const next of out.get(id) ?? []) {
			if (!comp.has(next)) continue;
			if (next === start) {
				const path = [id];
				while (path[0] !== start) path.unshift(prev.get(path[0]!)!);
				return [...path, start];
			}
			if (!prev.has(next) && next !== start) {
				prev.set(next, id);
				queue.push(next);
			}
		}
	}
	return [start, start];
}

export interface DeriveInput {
	scene: Scene;
	refs: ReadonlyMap<Id, string>;
	comments: readonly BoardComment[];
	round: Rounder;
}

export interface Derived {
	graph: Dict;
	layout: Dict;
	meaning: Dict;
}

export const MEANING_RULES: Dict = {
	label: "A connector's label states what flows or why the two nodes are linked; a shape's label names it.",
	note: "Text elements and sticky notes (shape note) are annotations. A note attached by a connector is about the node at the other end of it (rule connected); otherwise it is about the smallest node whose box contains it (inside); otherwise the nearest node within 80 units, edge to edge (nearest); otherwise nothing (none).",
	section:
		"A frame is a section; its name is the section title and the elements whose frame is that frame belong to it.",
	direction:
		"An arrowhead (arrow, triangle) on the end only reads start to end; on the start only, end to start. Other heads (dot, bar, diamond) are markers and carry no direction; cardinality heads (crow's feet) state a relation. Arrowheads on both ends, or none, are a link without direction.",
};

export function derive({ scene, refs, comments, round }: DeriveInput): Derived {
	const ref = (id: Id | undefined): string | null => (id === undefined ? null : (refs.get(id) ?? null));
	const els = scene.elements;
	const byId = new Map(els.map((e) => [e.id, e]));
	const boundsOf = new Map(els.map((e) => [e.id, elementBounds(e)]));
	const z = new Map(els.map((e, i) => [e.id, i]));
	const pos = (id: Id): number => {
		const b = boundsOf.get(id)!;
		return Math.round(b.y) * 1e6 + Math.round(b.x) + z.get(id)! / 1e6;
	};
	const byPos = (a: Id, b: Id): number => pos(a) - pos(b);

	// ----- graph -----------------------------------------------------------------------------
	const edges: Edge[] = [];
	const dangling: Dict[] = [];
	for (const c of els) {
		if (c.type !== "connector") continue;
		const s = c.start && byId.get(c.start.elementId);
		const e = c.end && byId.get(c.end.elementId);
		if (!s || !e) {
			dangling.push({
				connector: ref(c.id),
				bound: ref(s ? s.id : e ? e.id : undefined),
				free: s ? "end" : e ? "start" : "both",
			});
			continue;
		}
		const dir = directionOf(c);
		if (dir === "backward") edges.push({ connector: c, a: e.id, b: s.id, directed: true });
		else edges.push({ connector: c, a: s.id, b: e.id, directed: dir === "forward" });
	}

	const nodeIds = new Set<Id>();
	for (const e of els)
		if ((e.type === "shape" && !isNote(e)) || e.type === "image" || e.type === "table") nodeIds.add(e.id);
	for (const e of edges) {
		nodeIds.add(e.a);
		nodeIds.add(e.b);
	}
	const nodes = [...nodeIds].sort(byPos);

	const before = new Map<Id, Id[]>();
	const after = new Map<Id, Id[]>();
	const linked = new Map<Id, Id[]>();
	const add = (m: Map<Id, Id[]>, k: Id, v: Id): void => {
		const list = m.get(k);
		if (!list) m.set(k, [v]);
		else if (!list.includes(v)) list.push(v);
	};
	for (const e of edges) {
		if (e.directed) {
			add(after, e.a, e.b);
			add(before, e.b, e.a);
		} else {
			add(linked, e.a, e.b);
			add(linked, e.b, e.a);
		}
	}

	const directedNodes = nodes.filter((n) => before.has(n) || after.has(n));
	const sccs = components(directedNodes, after);
	const compOf = new Map<Id, number>();
	sccs.forEach((c, i) => c.forEach((n) => compOf.set(n, i)));
	// Longest-path layers over the condensation (Kahn).
	const preds: Set<number>[] = sccs.map(() => new Set());
	const succs: Set<number>[] = sccs.map(() => new Set());
	for (const [from, tos] of after) {
		for (const to of tos) {
			const a = compOf.get(from)!;
			const b = compOf.get(to)!;
			if (a !== b) {
				succs[a]!.add(b);
				preds[b]!.add(a);
			}
		}
	}
	const layer = sccs.map(() => 0);
	const waiting = preds.map((p) => p.size);
	const queue = waiting.flatMap((w, i) => (w === 0 ? [i] : []));
	for (let head = 0; head < queue.length; head++) {
		const c = queue[head]!;
		for (const s of succs[c]!) {
			layer[s] = Math.max(layer[s]!, layer[c]! + 1);
			if (--waiting[s]! === 0) queue.push(s);
		}
	}
	const rank = (n: Id): number => layer[compOf.get(n)!]!;
	const order = [...directedNodes].sort((a, b) => rank(a) - rank(b) || compOf.get(a)! - compOf.get(b)! || byPos(a, b));
	const depth = directedNodes.length === 0 ? 0 : Math.max(...directedNodes.map(rank)) + 1;
	const flow: string[][] = Array.from({ length: depth }, () => []);
	for (const n of order) flow[rank(n)]!.push(ref(n)!);

	const cycles: Dict[] = [];
	const inCycle = new Set<Id>();
	for (const comp of sccs) {
		const selfLoop = comp.length === 1 && (after.get(comp[0]!) ?? []).includes(comp[0]!);
		if (comp.length < 2 && !selfLoop) continue;
		const members = [...comp].sort(byPos);
		for (const m of members) inCycle.add(m);
		cycles.push({
			nodes: members.map((n) => ref(n)),
			example: exampleCycle(members[0]!, new Set(comp), after).map((n) => ref(n)),
		});
	}

	const entry = directedNodes.filter((n) => !before.has(n));
	const exit = directedNodes.filter((n) => !after.has(n));
	const entrySet = new Set(entry);
	const exitSet = new Set(exit);
	const nodeRecords: Dict = {};
	for (const n of nodes) {
		const a = after.get(n);
		const b = before.get(n);
		const l = linked.get(n);
		let role = "isolated";
		if (inCycle.has(n)) role = "cycle";
		else if (a || b) role = entrySet.has(n) ? "entry" : exitSet.has(n) ? "exit" : "middle";
		else if (l) role = "linked";
		const rec: Dict = { role };
		if (a || b) rec.step = rank(n) + 1;
		if (b) rec.before = b.map((x) => ref(x));
		if (a) rec.after = a.map((x) => ref(x));
		if (l) rec.linked = l.map((x) => ref(x));
		nodeRecords[ref(n)!] = rec;
	}

	// Weakly connected pieces, when the drawing falls apart into several.
	const seen = new Set<Id>();
	const pieces: string[][] = [];
	const neighbours = (n: Id): Id[] => [...(after.get(n) ?? []), ...(before.get(n) ?? []), ...(linked.get(n) ?? [])];
	for (const n of nodes) {
		if (seen.has(n) || neighbours(n).length === 0) continue;
		const piece: Id[] = [];
		const stack = [n];
		seen.add(n);
		while (stack.length > 0) {
			const cur = stack.pop()!;
			piece.push(cur);
			for (const m of neighbours(cur)) {
				if (seen.has(m)) continue;
				seen.add(m);
				stack.push(m);
			}
		}
		pieces.push(piece.sort(byPos).map((x) => ref(x)!));
	}

	const frames: Dict = {};
	const groups: Dict = {};
	for (const e of els) {
		if (e.frameId && byId.get(e.frameId)?.type === "frame")
			((frames[ref(e.frameId)!] ??= []) as string[]).push(ref(e.id)!);
		for (const g of e.groupIds) ((groups[g] ??= []) as string[]).push(ref(e.id)!);
	}

	const graph: Dict = {
		entry: entry.map((n) => ref(n)),
		exit: exit.map((n) => ref(n)),
		order: order.map((n) => ref(n)),
		flow,
		cycles,
		disconnected: nodes.filter((n) => !before.has(n) && !after.has(n) && !linked.has(n)).map((n) => ref(n)),
		...(pieces.length > 1 ? { pieces } : {}),
		...(dangling.length > 0 ? { dangling: dangling.slice(0, LIST_CAP) } : {}),
		containment: { frames, groups },
		nodes: nodeRecords,
	};

	// ----- layout ----------------------------------------------------------------------------
	const boxes = els.filter((e) => sectionOf(e) === "box");
	const holders = els.filter((e) => sectionOf(e) !== "linear");
	const cluster = (axis: 0 | 1): Dict[] => {
		const items = boxes
			.map((e) => {
				const [cx, cy] = centreOf(boundsOf.get(e.id)!);
				return { id: e.id, c: axis === 0 ? cx : cy, other: axis === 0 ? cy : cx };
			})
			.sort((p, q) => p.c - q.c);
		const groupsOut: { sum: number; items: typeof items }[] = [];
		for (const item of items) {
			const g = groupsOut[groupsOut.length - 1];
			if (g && Math.abs(item.c - g.sum / g.items.length) <= ALIGN_TOLERANCE) {
				g.sum += item.c;
				g.items.push(item);
			} else groupsOut.push({ sum: item.c, items: [item] });
		}
		return groupsOut
			.filter((g) => g.items.length > 1)
			.map((g) => ({
				[axis === 1 ? "y" : "x"]: round(g.sum / g.items.length),
				items: g.items.sort((p, q) => p.other - q.other).map((i) => ref(i.id)),
			}))
			.slice(0, LIST_CAP);
	};

	const inside: Dict[] = [];
	for (const e of holders) {
		const eb = boundsOf.get(e.id)!;
		let best: Element | undefined;
		let bestArea = Infinity;
		for (const o of holders) {
			if (o === e) continue;
			const ob = boundsOf.get(o.id)!;
			const area = ob.w * ob.h;
			if (area > eb.w * eb.h && area < bestArea && contains(ob, eb)) {
				best = o;
				bestArea = area;
			}
		}
		if (best && inside.length < LIST_CAP * 2) inside.push({ item: ref(e.id), within: ref(best.id) });
	}

	const overlaps: Dict[] = [];
	const sweep = boxes.map((e) => ({ id: e.id, b: boundsOf.get(e.id)! })).sort((p, q) => p.b.x - q.b.x);
	for (let i = 0; i < sweep.length && overlaps.length < LIST_CAP; i++) {
		const p = sweep[i]!;
		for (let j = i + 1; j < sweep.length && sweep[j]!.b.x < p.b.x + p.b.w; j++) {
			const q = sweep[j]!;
			const w = Math.min(p.b.x + p.b.w, q.b.x + q.b.w) - Math.max(p.b.x, q.b.x);
			const h = Math.min(p.b.y + p.b.h, q.b.y + q.b.h) - Math.max(p.b.y, q.b.y);
			if (w <= 0.5 || h <= 0.5 || contains(p.b, q.b) || contains(q.b, p.b)) continue;
			overlaps.push({ a: ref(p.id), b: ref(q.id), area: round(w * h) });
			if (overlaps.length >= LIST_CAP) break;
		}
	}

	const nearest: Dict[] = [];
	for (const e of boxes) {
		const eb = boundsOf.get(e.id)!;
		const ec = centreOf(eb);
		let best: Element | undefined;
		let bestGap = Infinity;
		for (const o of boxes) {
			if (o === e) continue;
			const g = gapBetween(eb, boundsOf.get(o.id)!);
			if (g < bestGap) {
				best = o;
				bestGap = g;
			}
		}
		if (!best) continue;
		const bc = centreOf(boundsOf.get(best.id)!);
		const dx = bc[0] - ec[0];
		const dy = bc[1] - ec[1];
		const dir = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "right" : "left") : dy >= 0 ? "below" : "above";
		nearest.push({ item: ref(e.id), nearest: ref(best.id), dir, gap: round(bestGap) });
	}

	const layout: Dict = {
		tolerance: ALIGN_TOLERANCE,
		rows: cluster(1),
		columns: cluster(0),
		inside,
		overlaps,
		nearest,
	};

	// ----- meaning ---------------------------------------------------------------------------
	const sections = els.filter((e) => e.type === "frame").map((e) => ({ frame: ref(e.id), title: textOf(e) }));
	const edgeMeaning = els
		.filter((c): c is ConnectorElement => c.type === "connector" && !!c.label?.text)
		.map((c) => ({
			connector: ref(c.id),
			from: ref(c.start?.elementId),
			to: ref(c.end?.elementId),
			says: c.label!.text,
		}));

	const candidates = els.filter((e) => (e.type === "shape" && !isNote(e)) || e.type === "image" || e.type === "table");
	const notes: Dict[] = [];
	for (const e of els) {
		if (!(e.type === "text" || isNote(e))) continue;
		const text = textOf(e);
		if (text.trim() === "") continue;
		const eb = boundsOf.get(e.id)!;
		const rec: Dict = { note: ref(e.id), text };
		const joined = edges.find((x) => x.connector.start?.elementId === e.id || x.connector.end?.elementId === e.id);
		const holder = candidates
			.filter((o) => contains(boundsOf.get(o.id)!, eb))
			.sort((p, q) => boundsOf.get(p.id)!.w * boundsOf.get(p.id)!.h - boundsOf.get(q.id)!.w * boundsOf.get(q.id)!.h)[0];
		if (joined) {
			const other =
				joined.connector.start?.elementId === e.id
					? joined.connector.end?.elementId
					: joined.connector.start?.elementId;
			rec.about = ref(other);
			rec.rule = "connected";
		} else if (holder) {
			rec.about = ref(holder.id);
			rec.rule = "inside";
		} else {
			let near: Element | undefined;
			let nearGap = NEAR;
			for (const o of candidates) {
				const g = gapBetween(eb, boundsOf.get(o.id)!);
				if (g <= nearGap) {
					near = o;
					nearGap = g;
				}
			}
			if (near) Object.assign(rec, { about: ref(near.id), rule: "nearest", gap: round(nearGap) });
			else Object.assign(rec, { about: null, rule: "none" });
		}
		const frame =
			e.frameId && byId.get(e.frameId)?.type === "frame"
				? e.frameId
				: els.find((f) => f.type === "frame" && contains(boundsOf.get(f.id)!, eb))?.id;
		if (frame) rec.section = ref(frame);
		notes.push(rec);
	}

	const threads = new Map<string, BoardComment[]>();
	for (const c of comments) (threads.get(c.thread) ?? threads.set(c.thread, []).get(c.thread)!).push(c);
	const commentOut: Dict[] = [];
	for (const [thread, list] of threads) {
		const first = list[0]!;
		const rec: Dict = { thread, status: list.some((c) => c.resolved) ? "resolved" : "open" };
		const a = first.anchor;
		if (a && "elementId" in a) {
			rec.on = ref(a.elementId);
			const el = byId.get(a.elementId);
			if (el) rec.at = [round(el.x + a.dx), round(el.y + a.dy)];
		} else if (a) rec.at = [round(a.x), round(a.y)];
		rec.messages = list.map((c) => ({ by: c.author, said: c.body }));
		commentOut.push(rec);
	}

	const meaning: Dict = {
		rules: MEANING_RULES,
		sections,
		edges: edgeMeaning,
		notes,
		...(commentOut.length > 0 ? { comments: commentOut } : {}),
	};
	return { graph, layout, meaning };
}
