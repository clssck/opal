import type { Rect } from "./geometry";

export interface LineageGroup {
	id: string;
	/** Layer position; groups with equal order share a column and stack vertically. */
	order: number;
}

export interface LineageLayoutInput {
	/** Node ids in a stable display order, each assigned to a group id from `groups`. */
	nodes: { id: string; group: string }[];
	/** Groups in declaration order; only groups with at least one node are laid out. */
	groups: LineageGroup[];
	/** Upstream -> downstream pairs between node ids in `nodes`. */
	edges: [from: string, to: string][];
	nodeW: number;
	nodeH: number;
	spacing: number;
}

export interface LineageLayout {
	/** Top-left corner per node id. */
	nodes: Map<string, { x: number; y: number }>;
	/** One frame rectangle per group. */
	frames: Map<string, Rect>;
	/** Global column index per node (layers left to right, sub-columns within a layer). */
	column: Map<string, number>;
	/**
	 * Every node sits on a global row grid of pitch `rowPitch`, so the horizontal line
	 * `y = k * rowPitch` runs between two rows in every column and never crosses a node. Long edges
	 * travel along these lanes.
	 */
	rowPitch: number;
}

const PAD = 20;
const SWEEPS = 4;

/**
 * Layered left-to-right layout driven by groups instead of by edge ranks, so the picture reads
 * sources -> staging -> intermediate -> marts -> exposures regardless of how the graph is wired.
 *
 * - Each distinct group `order` is a column; groups sharing an order are stacked bands in it.
 * - Inside a band, nodes that depend on another node of the same group move one sub-column right
 *   per hop (longest path), so chains of staging models never run backwards.
 * - Rows are ordered by barycentre sweeps (average vertical position of neighbours), alternating
 *   left-to-right and right-to-left, which removes most edge crossings without a heavy solver.
 * - All rows live on one global grid; a band reserves one extra row above its nodes for its title.
 */
export function layoutLineage(input: LineageLayoutInput): LineageLayout {
	const rowGap = 28 * input.spacing;
	const subGap = 56 * input.spacing;
	const layerGap = 110 * input.spacing;
	const { nodeW, nodeH } = input;
	const rowPitch = nodeH + rowGap;

	const groupOf = new Map(input.nodes.map((n) => [n.id, n.group]));
	const used = input.groups.filter((g) => input.nodes.some((n) => n.group === g.id));
	const preds = new Map<string, string[]>();
	const succs = new Map<string, string[]>();
	for (const [a, b] of input.edges) {
		if (!groupOf.has(a) || !groupOf.has(b)) continue;
		(succs.get(a) ?? succs.set(a, []).get(a)!).push(b);
		(preds.get(b) ?? preds.set(b, []).get(b)!).push(a);
	}

	// Sub-column of each node: longest chain of same-group predecessors.
	const sub = new Map<string, number>();
	const pending = new Map<string, number>();
	const queue: string[] = [];
	for (const n of input.nodes) {
		const inGroup = (preds.get(n.id) ?? []).filter((p) => groupOf.get(p) === n.group).length;
		pending.set(n.id, inGroup);
		sub.set(n.id, 0);
		if (inGroup === 0) queue.push(n.id);
	}
	for (let head = 0; head < queue.length; head++) {
		const id = queue[head]!;
		for (const next of succs.get(id) ?? []) {
			if (groupOf.get(next) !== groupOf.get(id)) continue;
			sub.set(next, Math.max(sub.get(next)!, sub.get(id)! + 1));
			const left = pending.get(next)! - 1;
			pending.set(next, left);
			if (left === 0) queue.push(next);
		}
	}

	// cols[group][subColumn] = node ids top to bottom.
	const cols = new Map<string, string[][]>();
	for (const g of used) cols.set(g.id, []);
	for (const n of input.nodes) {
		const lanes = cols.get(n.group)!;
		const k = sub.get(n.id)!;
		while (lanes.length <= k) lanes.push([]);
		lanes[k]!.push(n.id);
	}

	const orders = [...new Set(used.map((g) => g.order))].sort((a, b) => a - b);
	const layers = orders.map((o) => used.filter((g) => g.order === o));

	interface Band {
		/** Slot of the title row; nodes occupy slots first..first + rows - 1. */
		first: number;
		rows: number;
	}
	const place = (): { slot: Map<string, number>; bands: Map<string, Band> } => {
		const slot = new Map<string, number>();
		const bands = new Map<string, Band>();
		for (const layer of layers) {
			let cursor = 1;
			for (const g of layer) {
				const lanes = cols.get(g.id)!;
				const rows = Math.max(1, ...lanes.map((l) => l.length));
				bands.set(g.id, { first: cursor, rows });
				for (const lane of lanes) lane.forEach((id, r) => slot.set(id, cursor + r));
				cursor += rows + 1;
			}
		}
		return { slot, bands };
	};

	const sweep = (layerList: LineageGroup[][], neighbours: Map<string, string[]>): void => {
		for (const layer of layerList) {
			const { slot } = place();
			for (const g of layer) {
				for (const lane of cols.get(g.id)!) {
					const key = new Map<string, number>();
					for (const id of lane) {
						const around = (neighbours.get(id) ?? [])
							.map((m) => slot.get(m))
							.filter((v): v is number => v !== undefined);
						key.set(id, around.length ? around.reduce((s, v) => s + v, 0) / around.length : slot.get(id)!);
					}
					lane.sort((a, b) => key.get(a)! - key.get(b)!);
				}
			}
		}
	};
	for (let i = 0; i < SWEEPS; i++) {
		sweep(layers, preds);
		sweep([...layers].reverse(), succs);
	}
	sweep(layers, preds);

	const { slot, bands } = place();
	const nodes = new Map<string, { x: number; y: number }>();
	const frames = new Map<string, Rect>();
	const column = new Map<string, number>();
	const nodeY = (s: number): number => s * rowPitch + rowGap / 2;
	let layerX = 0;
	let columnBase = 0;
	for (const layer of layers) {
		const lanesInLayer = Math.max(1, ...layer.map((g) => cols.get(g.id)!.length));
		const width = PAD * 2 + lanesInLayer * nodeW + (lanesInLayer - 1) * subGap;
		for (const g of layer) {
			const band = bands.get(g.id)!;
			const top = nodeY(band.first) - PAD;
			frames.set(g.id, { x: layerX, y: top, w: width, h: nodeY(band.first + band.rows - 1) + nodeH + PAD - top });
			cols.get(g.id)!.forEach((lane, k) => {
				for (const id of lane) {
					nodes.set(id, { x: layerX + PAD + k * (nodeW + subGap), y: nodeY(slot.get(id)!) });
					column.set(id, columnBase + k);
				}
			});
		}
		layerX += width + layerGap;
		columnBase += lanesInLayer;
	}
	return { nodes, frames, column, rowPitch };
}
