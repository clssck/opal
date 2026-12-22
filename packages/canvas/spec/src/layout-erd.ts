import { type EdgeLabel, Graph, type GraphLabel, layout, type NodeLabel } from "@dagrejs/dagre";

export interface ErdLayoutInput {
	/** Tables in a stable display order. */
	tables: { id: string; w: number; h: number }[];
	/** Foreign key table -> referenced table. Self references and duplicates are ignored. */
	edges: [from: string, to: string][];
	direction: "LR" | "TB";
	spacing: number;
	/** Where isolated tables go: `grid` places them below the connected part, `omit` skips them. */
	isolated: "grid" | "omit";
}

interface Placed {
	ids: string[];
	pos: Map<string, { x: number; y: number }>;
	w: number;
	h: number;
}

/**
 * Compact relational layout. Connected tables are laid out per connected component with dagre
 * (layered, crossing-minimising, referenced tables to the left/top of the tables that point at
 * them), then the components are shelf-packed into a roughly 16:10 sheet so a schema with many
 * small islands does not become one very wide row. Tables with no relationship are packed in a
 * grid below. The result never overlaps: components occupy disjoint shelves and dagre separates
 * nodes within a component by the configured gaps.
 */
export function layoutErd(input: ErdLayoutInput): Map<string, { x: number; y: number }> {
	const gap = 40 * input.spacing;
	const size = new Map(input.tables.map((t) => [t.id, t]));
	const seen = new Set<string>();
	const adjacency = new Map<string, Set<string>>();
	const pairs: [string, string][] = [];
	for (const [a, b] of input.edges) {
		if (a === b || !size.has(a) || !size.has(b)) continue;
		const key = `${a}\u0000${b}`;
		if (seen.has(key)) continue;
		seen.add(key);
		pairs.push([a, b]);
		(adjacency.get(a) ?? adjacency.set(a, new Set()).get(a)!).add(b);
		(adjacency.get(b) ?? adjacency.set(b, new Set()).get(b)!).add(a);
	}

	const component = new Map<string, number>();
	const components: string[][] = [];
	for (const t of input.tables) {
		if (!adjacency.has(t.id) || component.has(t.id)) continue;
		const members: string[] = [];
		const stack = [t.id];
		component.set(t.id, components.length);
		while (stack.length) {
			const id = stack.pop()!;
			members.push(id);
			for (const next of adjacency.get(id) ?? []) {
				if (component.has(next)) continue;
				component.set(next, components.length);
				stack.push(next);
			}
		}
		components.push(members);
	}

	const placed: Placed[] = components.map((members) => {
		const g = new Graph<GraphLabel, NodeLabel, EdgeLabel>({ multigraph: false });
		g.setGraph({ rankdir: input.direction, nodesep: gap, ranksep: 110 * input.spacing, marginx: 0, marginy: 0 });
		g.setDefaultEdgeLabel(() => ({}));
		for (const id of members) g.setNode(id, { width: size.get(id)!.w, height: size.get(id)!.h });
		const inComponent = new Set(members);
		for (const [from, to] of pairs) if (inComponent.has(from)) g.setEdge(to, from);
		layout(g);
		const pos = new Map<string, { x: number; y: number }>();
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const id of members) {
			const n = g.node(id) as { x: number; y: number };
			const { w, h } = size.get(id)!;
			const x = n.x - w / 2;
			const y = n.y - h / 2;
			pos.set(id, { x, y });
			minX = Math.min(minX, x);
			minY = Math.min(minY, y);
			maxX = Math.max(maxX, x + w);
			maxY = Math.max(maxY, y + h);
		}
		for (const p of pos.values()) {
			p.x -= minX;
			p.y -= minY;
		}
		return { ids: members, pos, w: maxX - minX, h: maxY - minY };
	});

	const loose = input.isolated === "omit" ? [] : input.tables.filter((t) => !adjacency.has(t.id));
	const area = [...placed.map((p) => p.w * p.h), ...loose.map((t) => (t.w + gap) * (t.h + gap))].reduce(
		(s, v) => s + v,
		0,
	);
	const widest = Math.max(0, ...placed.map((p) => p.w), ...loose.map((t) => t.w));
	const sheetW = Math.max(widest, Math.sqrt(area * 1.6));

	const out = new Map<string, { x: number; y: number }>();
	let cursorY = 0;
	const byHeight = [...placed].sort((a, b) => b.h - a.h || b.w - a.w);
	cursorY = shelfPack(byHeight, sheetW, gap * 2, cursorY, (item, x, y) => {
		for (const [id, p] of item.pos) out.set(id, { x: x + p.x, y: y + p.y });
	});
	if (loose.length) {
		const cells: Placed[] = loose.map((t) => ({ ids: [t.id], pos: new Map([[t.id, { x: 0, y: 0 }]]), w: t.w, h: t.h }));
		shelfPack(cells, sheetW, gap, placed.length ? cursorY + gap * 2 : cursorY, (item, x, y) => {
			out.set(item.ids[0]!, { x, y });
		});
	}
	return out;
}

/** Left-to-right shelves of height = tallest item; returns the y below the last shelf. */
function shelfPack(
	items: Placed[],
	width: number,
	gap: number,
	startY: number,
	put: (item: Placed, x: number, y: number) => void,
): number {
	let x = 0;
	let y = startY;
	let rowH = 0;
	for (const item of items) {
		if (x > 0 && x + item.w > width) {
			x = 0;
			y += rowH + gap;
			rowH = 0;
		}
		put(item, x, y);
		x += item.w + gap;
		rowH = Math.max(rowH, item.h);
	}
	return y + rowH;
}
