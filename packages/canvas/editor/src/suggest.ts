import type { Element, Id, Scene } from "@opal/canvas-model";

/**
 * Next-step suggestions for quick-connect. The successor map is plain data (`successors.json` next to
 * the data icon pack); ranking works offline and instantly. A judge answer, when one arrives in time,
 * reorders the same candidates through `applyJudge`.
 */

export type NodeId = string;

export interface SuccessorNode {
	label: string;
	/** Preferred icon key, e.g. "logos:dbt". */
	icon: string;
	kind: string;
}

export interface SuccessorData {
	version: 1;
	nodes: Record<NodeId, SuccessorNode>;
	/** Likely next steps per node, most likely first. */
	next: Record<NodeId, NodeId[]>;
	byIcon: Record<string, NodeId>;
	byLabel: Record<string, NodeId>;
}

/** What a node on the board is: its text and, for an icon node, the icon key. */
export interface NodeRef {
	label: string;
	icon?: string;
}

export interface BoardNode extends NodeRef {
	id: Id;
}

export interface Suggestion {
	node: NodeId;
	label: string;
	icon: string;
	kind: string;
	/** A node on the board that already stands for this step and is not yet connected: picking it connects instead of adding. */
	existing?: Id;
	score: number;
}

/** Lowercase, accents stripped, words joined by single spaces. Must match the pack's `byLabel` keys. */
export function normalizeLabel(label: string): string {
	return label
		.normalize("NFD")
		.replace(/\p{M}+/gu, "")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.join(" ");
}

/** The successor-map node a board node stands for. A symbol-only logo (`logos:kafka-icon`) stands for its wordmark's node too. */
export function resolveNode(data: SuccessorData, ref: NodeRef): NodeId | null {
	const byIcon = ref.icon ? (data.byIcon[ref.icon] ?? data.byIcon[ref.icon.replace(/-icon$/, "")]) : undefined;
	return byIcon ?? data.byLabel[normalizeLabel(ref.label)] ?? null;
}

export const DEFAULT_SUGGESTION_LIMIT = 12;

export interface RankInput {
	data: SuccessorData;
	source: BoardNode;
	board: readonly BoardNode[];
	/** Ids of board nodes already linked to the source. */
	connected: ReadonlySet<Id>;
	/** Node ids the user picked lately, newest first. */
	recent: readonly NodeId[];
	limit?: number;
}

/**
 * Candidates for the step after `source`, best first. Order comes from the successor map; steps the user
 * picks often rise, steps already on the board and not yet linked rise further (and point at that node),
 * steps already linked sink.
 */
export function rankSuccessors(input: RankInput): Suggestion[] {
	const { data, source, board, connected, recent } = input;
	const limit = input.limit ?? DEFAULT_SUGGESTION_LIMIT;
	const key = resolveNode(data, source);
	const scores = new Map<NodeId, number>();
	(key ? (data.next[key] ?? []) : []).forEach((n, i) => {
		if (data.nodes[n] && n !== key && !scores.has(n)) scores.set(n, 1 / (1 + i * 0.5));
	});

	recent.forEach((n, i) => {
		if (!data.nodes[n] || n === key) return;
		const bonus = 0.3 * (1 - i / recent.length);
		const cur = scores.get(n);
		scores.set(n, cur === undefined ? 0.05 + bonus * 0.3 : cur + bonus);
	});

	const existing = new Map<NodeId, Id>();
	for (const b of board) {
		if (b.id === source.id) continue;
		const n = resolveNode(data, b);
		const cur = n ? scores.get(n) : undefined;
		if (!n || cur === undefined) continue;
		if (connected.has(b.id)) {
			scores.set(n, cur * 0.2);
		} else if (!existing.has(n)) {
			existing.set(n, b.id);
			scores.set(n, cur + 0.5);
		}
	}

	return [...scores]
		.map(([n, score], i) => ({ n, score, i }))
		.sort((a, b) => b.score - a.score || a.i - b.i)
		.slice(0, limit)
		.map(({ n, score }) => {
			const info = data.nodes[n]!;
			const ex = existing.get(n);
			return { node: n, label: info.label, icon: info.icon, kind: info.kind, score, ...(ex ? { existing: ex } : {}) };
		});
}

export interface JudgePick {
	choice: string | null;
	probabilities: Record<string, number>;
}

/**
 * Reorder `ranked` by the judge's probabilities, keeping a quarter of the weight on the static score so
 * a confident answer wins but a vague one only nudges. An answer that picks nothing and gives every
 * candidate little weight leaves the order alone.
 */
export function applyJudge(ranked: readonly Suggestion[], pick: JudgePick): Suggestion[] {
	const probs = ranked.map((s) => pick.probabilities[s.node] ?? 0);
	const total = probs.reduce((a, b) => a + b, 0);
	if (total <= 0 || (pick.choice === null && Math.max(...probs) < 0.3)) return [...ranked];
	const top = Math.max(...ranked.map((s) => s.score), 1e-9);
	return ranked
		.map((s, i) => ({ s, i, v: 0.75 * (probs[i]! / total) + 0.25 * (s.score / top) }))
		.sort((a, b) => b.v - a.v || a.i - b.i)
		.map(({ s }) => s);
}

/** Text and icon key of a board element, or null when it is not a labelled shape or icon. */
export function describeNode(scene: Pick<Scene, "assets">, el: Element): BoardNode | null {
	if (el.type === "shape") return el.label?.text ? { id: el.id, label: el.label.text } : null;
	if (el.type !== "image") return null;
	const icon = scene.assets[el.assetId]?.source?.iconKey;
	return el.label?.text || icon ? { id: el.id, label: el.label?.text ?? "", ...(icon ? { icon } : {}) } : null;
}

export interface Surroundings {
	source: BoardNode | null;
	board: BoardNode[];
	connected: Set<Id>;
	/** Labels of the nodes closest to the source, nearest first, at most `max`. */
	neighbours: string[];
}

/** What the board looks like around `sourceId`: every describable node, who is linked to it, and the nearest labels. */
export function surroundings(scene: Pick<Scene, "assets" | "elements">, sourceId: Id, max = 20): Surroundings {
	const src = scene.elements.find((e) => e.id === sourceId);
	const board: BoardNode[] = [];
	const centre = new Map<Id, [number, number]>();
	for (const el of scene.elements) {
		const d = describeNode(scene, el);
		if (!d) continue;
		board.push(d);
		centre.set(el.id, [el.x + el.w / 2, el.y + el.h / 2]);
	}
	const connected = new Set<Id>();
	for (const el of scene.elements) {
		if (el.type !== "connector") continue;
		if (el.start?.elementId === sourceId && el.end) connected.add(el.end.elementId);
		if (el.end?.elementId === sourceId && el.start) connected.add(el.start.elementId);
	}
	const c = centre.get(sourceId) ?? [0, 0];
	const neighbours = board
		.filter((b) => b.id !== sourceId && b.label.trim() !== "")
		.map((b) => ({ label: b.label, d: Math.hypot(centre.get(b.id)![0] - c[0], centre.get(b.id)![1] - c[1]) }))
		.sort((a, b) => a.d - b.d)
		.slice(0, max)
		.map((b) => b.label);
	return {
		source: src ? (board.find((b) => b.id === src.id) ?? { id: src.id, label: "" }) : null,
		board,
		connected,
		neighbours,
	};
}
