import type { Binding, ConnectorElement, Element, Id, Vec2 } from "@opal/canvas-model";
import { isBindable, routeConnector } from "./binding";
import type { ConnectHost } from "./connect";
import { LABEL_ROOM, footprint } from "./quickconnect";
import { patchElement } from "./store";

/**
 * Tidy layout: arrange connected nodes as a layered left-to-right flow. Layers come from the longest
 * path through the connectors (cycles are broken at a back edge), the order inside a layer from
 * barycentre sweeps, and the vertical position from the neighbours' centres with a minimum gap.
 * Dependency-free; the plan is pure data that `tidyStep` applies. The editor loads this module when a tidy is first asked for.
 */

const LAYER_GAP = 110;
const ROW_GAP = 44;
const BLOCK_GAP = 90;
const CELL_GAP = 50;
const SWEEPS = 4;
const RELAX_ROUNDS = 3;
const MIN_MOVE = 0.5;

export interface TidyPlan {
	/** Top-left of every node that moves, before and after. */
	from: Map<Id, Vec2>;
	to: Map<Id, Vec2>;
	/** New bindings of connectors whose ends should face the flow. */
	links: Map<Id, { start?: Binding; end?: Binding }>;
}

interface Edge {
	id: Id;
	from: Id;
	to: Id;
}

interface Block {
	pos: Map<Id, Vec2>;
	w: number;
	h: number;
	rank: Map<Id, number>;
	back: Set<Id>;
	/** Per long edge: the heights of its first and last lane, relative to the block's top. */
	lanes: Map<Id, { first: number; last: number }>;
}

const sameAnchor = (a: Vec2 | undefined, b: Vec2 | undefined): boolean =>
	a === undefined || b === undefined ? a === b : a[0] === b[0] && a[1] === b[1];

/**
 * Plan a tidy of the connected groups the selection touches, or of the whole board when nothing is
 * selected. Null when there is nothing to arrange or everything already sits where it would go.
 */
export function planTidy(elements: readonly Element[], selection: ReadonlySet<Id>): TidyPlan | null {
	const nodes = elements.filter((e) => isBindable(e) && !e.locked);
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const edges: Edge[] = [];
	const adjacent = new Map<Id, Id[]>();
	for (const c of elements) {
		if (c.type !== "connector" || !c.start || !c.end) continue;
		const a = c.start.elementId;
		const b = c.end.elementId;
		if (a === b || !byId.has(a) || !byId.has(b)) continue;
		const reversed = c.endHead === "none" && c.startHead !== "none";
		edges.push({ id: c.id, from: reversed ? b : a, to: reversed ? a : b });
		(adjacent.get(a) ?? adjacent.set(a, []).get(a)!).push(b);
		(adjacent.get(b) ?? adjacent.set(b, []).get(b)!).push(a);
	}

	const seeds = new Set<Id>();
	for (const id of selection) {
		if (byId.has(id)) seeds.add(id);
		const sel = elements.find((e) => e.id === id);
		if (sel?.type === "connector") {
			if (sel.start && byId.has(sel.start.elementId)) seeds.add(sel.start.elementId);
			if (sel.end && byId.has(sel.end.elementId)) seeds.add(sel.end.elementId);
		}
	}
	if (selection.size > 0 && seeds.size === 0) return null;

	const seen = new Set<Id>();
	const groups: Id[][] = [];
	for (const n of nodes) {
		if (seen.has(n.id)) continue;
		const members: Id[] = [];
		const stack = [n.id];
		seen.add(n.id);
		while (stack.length > 0) {
			const id = stack.pop()!;
			members.push(id);
			for (const next of adjacent.get(id) ?? []) {
				if (seen.has(next)) continue;
				seen.add(next);
				stack.push(next);
			}
		}
		if (selection.size === 0 || members.some((m) => seeds.has(m))) groups.push(members);
	}
	if (groups.length === 0) return null;

	const chosen = new Set(groups.flat());
	let originX = Infinity;
	let originY = Infinity;
	for (const id of chosen) {
		const b = footprint(byId.get(id)!);
		originX = Math.min(originX, b.x);
		originY = Math.min(originY, b.y);
	}

	const linked = groups
		.filter((g) => g.length > 1)
		.map((g) =>
			layoutBlock(
				g.map((id) => byId.get(id)!),
				edges.filter((e) => g.includes(e.from) && g.includes(e.to)),
			),
		);
	const placed = new Map<Id, Vec2>();
	const rank = new Map<Id, number>();
	const back = new Set<Id>();
	const lanes = new Map<Id, { first: number; last: number }>();
	let y = 0;
	let width = 0;
	// Largest block first reads best; ties keep board order.
	const order = linked.map((b, i) => ({ b, i, top: Math.min(...[...b.pos.keys()].map((id) => byId.get(id)!.y)) }));
	order.sort((p, q) => p.top - q.top || p.i - q.i);
	for (const { b } of order) {
		for (const [id, p] of b.pos) placed.set(id, [p[0], p[1] + y]);
		for (const [id, r] of b.rank) rank.set(id, r);
		for (const id of b.back) back.add(id);
		for (const [id, l] of b.lanes) lanes.set(id, { first: l.first + y, last: l.last + y });
		y += b.h + BLOCK_GAP;
		width = Math.max(width, b.w);
	}

	const loose = groups.filter((g) => g.length === 1).map((g) => byId.get(g[0]!)!);
	if (loose.length > 0) {
		const wrap = Math.max(width, 900);
		let x = 0;
		let rowH = 0;
		for (const n of loose) {
			const f = footprint(n);
			if (x > 0 && x + f.w > wrap) {
				x = 0;
				y += rowH + CELL_GAP;
				rowH = 0;
			}
			placed.set(n.id, [x, y]);
			x += f.w + CELL_GAP;
			rowH = Math.max(rowH, f.h);
		}
	}

	const plan: TidyPlan = { from: new Map(), to: new Map(), links: new Map() };
	for (const [id, p] of placed) {
		const n = byId.get(id)!;
		const target: Vec2 = [originX + p[0], originY + p[1]];
		if (Math.abs(target[0] - n.x) < MIN_MOVE && Math.abs(target[1] - n.y) < MIN_MOVE) continue;
		plan.from.set(id, [n.x, n.y]);
		plan.to.set(id, target);
	}

	for (const e of edges) {
		const conn = elements.find((c): c is ConnectorElement => c.id === e.id)!;
		const forward = (rank.get(e.to) ?? 0) > (rank.get(e.from) ?? 0) && !back.has(e.id);
		const face = (b: Binding, anchor: Vec2 | undefined): Binding => {
			if (byId.get(b.elementId)?.type === "table") return b;
			const { anchor: _old, ...rest } = b;
			return anchor ? { ...rest, anchor } : rest;
		};
		const flip = e.from !== conn.start!.elementId;
		// A long edge leaves and arrives at the height of its lane, where the layout kept the layers in between clear.
		const lane = lanes.get(e.id);
		const frac = (id: Id, laneY: number | undefined): number => {
			const n = byId.get(id)!;
			return laneY === undefined ? 0.5 : Math.min(0.88, Math.max(0.12, (laneY - placed.get(id)![1]) / n.h));
		};
		const fromY = frac(e.from, lane?.first);
		const toY = frac(e.to, lane?.last);
		const startAnchor: Vec2 | undefined = forward ? (flip ? [0, toY] : [1, fromY]) : undefined;
		const endAnchor: Vec2 | undefined = forward ? (flip ? [1, fromY] : [0, toY]) : undefined;
		const start = face(conn.start!, startAnchor);
		const end = face(conn.end!, endAnchor);
		if (!sameAnchor(start.anchor, conn.start!.anchor) || !sameAnchor(end.anchor, conn.end!.anchor))
			plan.links.set(e.id, { start, end });
	}
	return plan.to.size === 0 && plan.links.size === 0 ? null : plan;
}

/** Lay one connected group out; positions are relative to the block's top-left. */
function layoutBlock(nodes: Element[], edges: Edge[]): Block {
	const ids = nodes.map((n) => n.id);
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const outgoing = new Map<Id, number[]>();
	edges.forEach((e, i) => (outgoing.get(e.from) ?? outgoing.set(e.from, []).get(e.from)!).push(i));
	const hasIn = new Set(edges.map((e) => e.to));

	// Depth-first walk from the sources; an edge into a node still on the stack closes a cycle and is set aside.
	const color = new Map<Id, 1 | 2>();
	const backIdx = new Set<number>();
	const roots = [...ids].sort(
		(a, b) =>
			Number(hasIn.has(a)) - Number(hasIn.has(b)) || byId.get(a)!.x - byId.get(b)!.x || byId.get(a)!.y - byId.get(b)!.y,
	);
	for (const root of roots) {
		if (color.has(root)) continue;
		color.set(root, 1);
		const stack: { id: Id; i: number }[] = [{ id: root, i: 0 }];
		while (stack.length > 0) {
			const top = stack[stack.length - 1]!;
			const list = outgoing.get(top.id) ?? [];
			if (top.i < list.length) {
				const idx = list[top.i++]!;
				const to = edges[idx]!.to;
				const c = color.get(to);
				if (c === 1) backIdx.add(idx);
				else if (c === undefined) {
					color.set(to, 1);
					stack.push({ id: to, i: 0 });
				}
			} else {
				color.set(top.id, 2);
				stack.pop();
			}
		}
	}
	const forward = edges.filter((_, i) => !backIdx.has(i));
	const preds = new Map<Id, Id[]>();
	const succs = new Map<Id, Id[]>();
	for (const e of forward) {
		(preds.get(e.to) ?? preds.set(e.to, []).get(e.to)!).push(e.from);
		(succs.get(e.from) ?? succs.set(e.from, []).get(e.from)!).push(e.to);
	}

	// Longest-path layers.
	const rank = new Map<Id, number>(ids.map((id) => [id, 0]));
	const pending = new Map<Id, number>(ids.map((id) => [id, (preds.get(id) ?? []).length]));
	const queue = ids.filter((id) => pending.get(id) === 0);
	for (let head = 0; head < queue.length; head++) {
		const id = queue[head]!;
		for (const next of succs.get(id) ?? []) {
			rank.set(next, Math.max(rank.get(next)!, rank.get(id)! + 1));
			const left = pending.get(next)! - 1;
			pending.set(next, left);
			if (left === 0) queue.push(next);
		}
	}
	// A long edge gets a dummy node in every layer it crosses: it claims a lane there, so real nodes keep clear of its line.
	const lane = new Set<Id>();
	const chainPreds = new Map<Id, Id[]>();
	const chainSuccs = new Map<Id, Id[]>();
	const link = (a: Id, b: Id): void => {
		(chainSuccs.get(a) ?? chainSuccs.set(a, []).get(a)!).push(b);
		(chainPreds.get(b) ?? chainPreds.set(b, []).get(b)!).push(a);
	};
	const startY = new Map<Id, number>(nodes.map((n) => [n.id, n.y + n.h / 2]));
	for (const e of forward) {
		const span = rank.get(e.to)! - rank.get(e.from)!;
		let prev = e.from;
		for (let k = 1; k < span; k++) {
			const d = `${e.id}~${k}`;
			lane.add(d);
			rank.set(d, rank.get(e.from)! + k);
			startY.set(d, (startY.get(e.from)! * (span - k) + startY.get(e.to)! * k) / span);
			link(prev, d);
			prev = d;
		}
		link(prev, e.to);
	}
	const depth = Math.max(...rank.values());
	const layers: Id[][] = Array.from({ length: depth + 1 }, () => []);
	for (const id of [...rank.keys()].sort(
		(a, b) => startY.get(a)! - startY.get(b)! || (byId.get(a)?.x ?? 0) - (byId.get(b)?.x ?? 0),
	))
		layers[rank.get(id)!]!.push(id);

	// Barycentre sweeps cut crossings; a node without neighbours that way keeps its place.
	const norm = new Map<Id, number>();
	for (const layer of layers) layer.forEach((id, i) => norm.set(id, (i + 0.5) / layer.length));
	const sweep = (order: number[], toward: Map<Id, Id[]>): void => {
		for (const r of order) {
			const layer = layers[r]!;
			const key = new Map<Id, number>();
			for (const id of layer) {
				const around = toward.get(id) ?? [];
				key.set(id, around.length > 0 ? around.reduce((s, n) => s + norm.get(n)!, 0) / around.length : norm.get(id)!);
			}
			layer.sort((a, b) => key.get(a)! - key.get(b)!);
			layer.forEach((id, i) => norm.set(id, (i + 0.5) / layer.length));
		}
	};
	const down = layers.map((_, r) => r).slice(1);
	const up = layers
		.map((_, r) => r)
		.slice(0, -1)
		.reverse();
	for (let i = 0; i < SWEEPS; i++) {
		sweep(down, chainPreds);
		sweep(up, chainSuccs);
	}

	// Vertical placement on node body centres; an icon's caption claims room below its picture.
	const above = (id: Id): number => (lane.has(id) ? 0 : byId.get(id)!.h / 2);
	const below = (id: Id): number => {
		const n = byId.get(id);
		return n ? n.h / 2 + (n.type === "image" && n.label?.text ? LABEL_ROOM : 0) : 0;
	};
	const cy = new Map<Id, number>();
	for (const layer of layers) {
		let cursor = 0;
		for (const id of layer) {
			cy.set(id, cursor + above(id));
			cursor += above(id) + below(id) + ROW_GAP;
		}
		const mid = (cursor - ROW_GAP) / 2;
		for (const id of layer) cy.set(id, cy.get(id)! - mid);
	}
	const settle = (layer: Id[], neighbours: Map<Id, Id[]>): void => {
		const want = layer.map((id) => {
			const around = neighbours.get(id) ?? [];
			return around.length > 0 ? around.reduce((s, n) => s + cy.get(n)!, 0) / around.length : cy.get(id)!;
		});
		const at: number[] = [];
		layer.forEach((id, i) =>
			at.push(i === 0 ? want[0]! : Math.max(want[i]!, at[i - 1]! + below(layer[i - 1]!) + ROW_GAP + above(id))),
		);
		const shift = layer.reduce((s, _, i) => s + want[i]! - at[i]!, 0) / layer.length;
		layer.forEach((id, i) => cy.set(id, at[i]! + shift));
	};
	for (let round = 0; round < RELAX_ROUNDS; round++) {
		for (let r = 1; r < layers.length; r++) settle(layers[r]!, chainPreds);
		for (let r = layers.length - 2; r >= 0; r--) settle(layers[r]!, chainSuccs);
	}

	let top = Infinity;
	let bottom = -Infinity;
	for (const layer of layers) {
		for (const id of layer) {
			top = Math.min(top, cy.get(id)! - above(id));
			bottom = Math.max(bottom, cy.get(id)! + below(id));
		}
	}
	const pos = new Map<Id, Vec2>();
	let x = 0;
	for (const layer of layers) {
		const real = layer.filter((id) => !lane.has(id));
		const colW = Math.max(0, ...real.map((id) => byId.get(id)!.w));
		for (const id of real) pos.set(id, [x + (colW - byId.get(id)!.w) / 2, cy.get(id)! - above(id) - top]);
		x += colW + LAYER_GAP;
	}
	const laneHeights = new Map<Id, { first: number; last: number }>();
	for (const e of forward) {
		const span = rank.get(e.to)! - rank.get(e.from)!;
		if (span > 1)
			laneHeights.set(e.id, { first: cy.get(`${e.id}~1`)! - top, last: cy.get(`${e.id}~${span - 1}`)! - top });
	}
	return {
		pos,
		w: x - LAYER_GAP,
		h: bottom - top,
		rank,
		back: new Set([...backIdx].map((i) => edges[i]!.id)),
		lanes: laneHeights,
	};
}

/**
 * The elements `t` (0..1) of the way through a plan: nodes between their old and new places, the
 * connectors that touch them re-bound and re-routed. Works on the current elements, so changes made
 * by others while an animation runs are kept.
 */
export function tidyStep(elements: readonly Element[], plan: TidyPlan, t: number): Element[] {
	const moved = new Set<Id>();
	const next = elements.map((el) => {
		const from = plan.from.get(el.id);
		const to = plan.to.get(el.id);
		if (!from || !to) return el;
		moved.add(el.id);
		return patchElement(el, { x: from[0] + (to[0] - from[0]) * t, y: from[1] + (to[1] - from[1]) * t });
	});
	const lookup = new Map(next.map((e) => [e.id, e]));
	return next.map((el) => {
		if (el.type !== "connector") return el;
		const link = plan.links.get(el.id);
		const touches = (el.start && moved.has(el.start.elementId)) || (el.end && moved.has(el.end.elementId));
		if (!link && !touches) return el;
		const conn: ConnectorElement = { ...el, ...link };
		return patchElement(el, { ...link, ...routeConnector(conn, (id) => lookup.get(id)) });
	});
}

/** Tidy now, without animation, as one undo step. False when there was nothing to do. */
export function tidyNow(
	host: ConnectHost,
	plan: TidyPlan | null = planTidy(host.store.elements, host.store.state.selection),
): boolean {
	if (!plan) return false;
	const { store, history } = host;
	const before = history.snapshot();
	store.setElements(tidyStep(store.elements, plan, 1));
	return history.commit("Tidy layout", before);
}
