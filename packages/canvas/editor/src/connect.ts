import {
	elementBounds,
	newId,
	type Asset,
	type Binding,
	type Box,
	type ConnectorElement,
	type Element,
	type Id,
	type ShapeKind,
	type Style,
	type Vec2,
} from "@opal/canvas-model";
import type { Pt } from "@opal/canvas-render";
import { inFrame } from "./actions";
import { BIND_GAP, makeBinding, routeConnector, type BindTarget, type Lookup } from "./binding";
import type { History } from "./history";
import { createImage, createShape } from "./ops";
import {
	ANCHOR,
	LABEL_ROOM,
	OPPOSITE,
	VEC,
	connectorLike,
	footprint,
	isConnectNode,
	newConnector,
	sidePoint,
	type ConnectNode,
	type Side,
} from "./quickconnect";
import type { Defaults, Store } from "./store";

/**
 * Quick-connect actions: adding a node beside another with a bound connector, and connecting existing nodes. They work
 * on a `Store` and `History` so they run without a DOM. The editor loads this module when a connection is first made,
 * so the handles and their gesture (`quickconnect.ts`) are all the first load carries.
 */

/** Least connector left visible between a node and the one created beside it, scene units. */
export const NODE_GAP = 80;
/** Largest gap, so a very wide or tall source does not push its neighbour far away. */
const MAX_GAP = 240;
/** Breathing room kept around other nodes when looking for a free slot. */
const CLEARANCE = 12;
const DEFAULT_SIZE = { w: 160, h: 80 };
const ICON_SIZE = 64;
const MAX_SLOT_TRIES = 24;

function overlaps(a: Box, b: Box, pad: number): boolean {
	return a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;
}

/** Dominant side of `from` that faces `to`. */
export function sideToward(from: Pt, to: Pt): Side {
	const dx = to[0] - from[0];
	const dy = to[1] - from[1];
	if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
	return dy >= 0 ? "down" : "up";
}

/**
 * Empty space between `source` and a node added on `side`: about the source's width beside it, 0.8 of its height
 * above or below, never so little that less than `NODE_GAP` of connector shows between the bindings.
 */
export function slotGap(source: Element, side: Side): number {
	const b = elementBounds(source);
	const want = VEC[side][0] !== 0 ? b.w : b.h * 0.8;
	return Math.round(Math.min(MAX_GAP, Math.max(NODE_GAP + 2 * BIND_GAP, want)));
}

export interface SlotOptions {
	/** Empty space between the source and the new node; `slotGap` by default. */
	gap?: number;
	/** Height that hangs below the new node, i.e. an icon's caption. */
	below?: number;
}

/**
 * Where a node of `size` goes when added on `side` of `source`: `gap` away, centred on the source's
 * axis. When that spot is taken, it slides along the side (below/right first, then above/left) and
 * finally outward, so repeated adds fan out instead of stacking.
 */
export function planSlot(
	elements: readonly Element[],
	source: Element,
	side: Side,
	size: { w: number; h: number },
	opts: SlotOptions = {},
): Box {
	const gap = opts.gap ?? slotGap(source, side);
	const below = opts.below ?? 0;
	const sb = footprint(source);
	const v = VEC[side];
	const horizontal = v[0] !== 0;
	const at = (along: number, cross: number): Box => {
		if (horizontal) {
			const x = v[0] > 0 ? sb.x + sb.w + gap + along : sb.x - gap - size.w - along;
			const bodyH = source.type === "image" && source.label?.text ? sb.h - LABEL_ROOM : sb.h;
			return { x, y: sb.y + bodyH / 2 - size.h / 2 + cross, w: size.w, h: size.h };
		}
		const y = v[1] > 0 ? sb.y + sb.h + gap + along : sb.y - gap - below - size.h - along;
		return { x: sb.x + sb.w / 2 - size.w / 2 + cross, y, w: size.w, h: size.h };
	};
	const obstacles = elements
		.filter((e) => e.type !== "connector" && e.type !== "freedraw" && e.type !== "frame" && e.id !== source.id)
		.map(footprint);
	const free = (b: Box): boolean => !obstacles.some((o) => overlaps({ ...b, h: b.h + below }, o, CLEARANCE));
	const crossStep = (horizontal ? size.h + below : size.w) + NODE_GAP / 2;
	const alongStep = (horizontal ? size.w : size.h + below) + NODE_GAP;
	for (let outward = 0; outward < 6; outward++) {
		for (let k = 0; k < MAX_SLOT_TRIES; k++) {
			const n = Math.ceil(k / 2);
			const cross = k === 0 ? 0 : (k % 2 === 1 ? 1 : -1) * n * crossStep;
			const box = at(outward * alongStep, cross);
			if (free(box)) return box;
		}
	}
	return at(0, 0);
}

/** A node like `source` (same type, size and style) with no label, link or data, at `box`. */
function cloneNode(source: ConnectNode, box: Box): ConnectNode {
	const { label: _label, link: _link, data: _data, ...keep } = source;
	return {
		...keep,
		id: newId(),
		x: box.x,
		y: box.y,
		w: source.w,
		h: source.h,
		angle: 0,
		groupIds: [],
		locked: false,
		version: 1,
	};
}

/** A bound connector from `side` of `from` to `toSide` of `to` (the opposite side by default), routed and styled from the defaults or `like`. */
export function connectorBetween(
	d: Defaults,
	from: ConnectNode,
	to: ConnectNode,
	side: Side,
	toSide: Side = OPPOSITE[side],
	like?: ConnectorElement,
): ConnectorElement {
	const bind = (el: ConnectNode, s: Side): Binding => ({ elementId: el.id, anchor: ANCHOR[s], gap: BIND_GAP });
	const base = newConnector(d, [sidePoint(from, side), sidePoint(to, toSide)], like);
	const bound: ConnectorElement = { ...base, start: bind(from, side), end: bind(to, toSide) };
	const lookup: Lookup = (id) => (id === from.id ? from : id === to.id ? to : undefined);
	return { ...bound, ...routeConnector(bound, lookup) };
}

export interface ConnectHost {
	readonly store: Store;
	readonly history: History;
}

/** What the new node is. */
export type NodeSpec = { kind: "same" } | { kind: "shape"; shape: ShapeKind } | { kind: "image"; asset: Asset };

export interface ConnectOptions {
	spec?: NodeSpec;
	/** Text of the new node (an icon's caption sits below it). */
	label?: string;
	/** Centre of the new node; by default it goes into the free slot beside the source. */
	at?: Vec2;
}

/**
 * The style a new node takes from the node it grows out of, so a styled diagram stays consistent: the whole style when
 * both are the same kind of node, otherwise the look of the text and outline but not the fill or corner radius.
 */
function inheritStyle(source: ConnectNode, node: ConnectNode): Style {
	if (source.type === node.type) return { ...source.style };
	const { fill: _fill, fillStyle: _fillStyle, radius: _radius, ...look } = source.style;
	return { ...node.style, ...look };
}

function newNode(source: ConnectNode, spec: NodeSpec, box: Box, d: Defaults, label: string | undefined): ConnectNode {
	let node: ConnectNode;
	if (spec.kind === "image") {
		node = createImage(spec.asset, box, d);
	} else if (spec.kind === "shape") {
		node = createShape(spec.shape, box, d);
	} else {
		node = cloneNode(source, box);
	}
	node = { ...node, style: inheritStyle(source, node) };
	if (!label) return node;
	// A caption sits where the source's does (an icon's below it), when the source is the same kind of node.
	const position = source.type === node.type ? source.label?.position : undefined;
	return { ...node, label: position ? { text: label, position } : { text: label } };
}

function sizeFor(source: ConnectNode, spec: NodeSpec): { w: number; h: number } {
	if (spec.kind === "same") return { w: source.w, h: source.h };
	if (spec.kind === "shape") return source.type === "shape" ? { w: source.w, h: source.h } : DEFAULT_SIZE;
	if (source.type === "image") return { w: source.w, h: source.h };
	const k = ICON_SIZE / Math.max(spec.asset.width, spec.asset.height, 1);
	return { w: Math.max(1, Math.round(spec.asset.width * k)), h: Math.max(1, Math.round(spec.asset.height * k)) };
}

/**
 * Add a node on `side` of the source and a bound connector from the source to it, as one undo step.
 * The new node is selected. Returns null when the source cannot be connected.
 */
export function connectNew(
	host: ConnectHost,
	sourceId: Id,
	side: Side,
	opts: ConnectOptions = {},
): { node: ConnectNode; connector: ConnectorElement } | null {
	const { store, history } = host;
	const source = store.get(sourceId);
	if (!isConnectNode(source) || source.locked) return null;
	const spec: NodeSpec = opts.spec ?? { kind: "same" };
	const size = sizeFor(source, spec);
	const captioned = !!opts.label && (spec.kind === "image" || (spec.kind === "same" && source.type === "image"));
	const box: Box = opts.at
		? { x: opts.at[0] - size.w / 2, y: opts.at[1] - size.h / 2, ...size }
		: planSlot(store.elements, source, side, size, { below: captioned ? LABEL_ROOM : 0 });
	const node = inFrame(store.elements, newNode(source, spec, box, store.state.defaults, opts.label));
	// A drop point can lie anywhere: leave the handle that was used and arrive on the side of the new node that faces the source.
	const arrive = opts.at
		? sideToward([box.x + box.w / 2, box.y + box.h / 2], [source.x + source.w / 2, source.y + source.h / 2])
		: OPPOSITE[side];
	const connector = inFrame(
		[...store.elements, node],
		connectorBetween(store.state.defaults, source, node, side, arrive, connectorLike(store.elements, source.id)),
	);
	history.transact("Add node", () => {
		const assets =
			spec.kind === "image" && !(spec.asset.id in store.scene.assets)
				? { ...store.scene.assets, [spec.asset.id]: spec.asset }
				: undefined;
		store.setElements([...store.elements, node, connector], assets);
		store.setSelection([node.id]);
	});
	return { node, connector };
}

/** Connect an existing node to the source with a new bound connector, as one undo step. */
export function connectExisting(host: ConnectHost, sourceId: Id, targetId: Id, side?: Side): ConnectorElement | null {
	const { store, history } = host;
	const source = store.get(sourceId);
	const target = store.get(targetId);
	if (!isConnectNode(source) || !isConnectNode(target) || source.id === target.id) return null;
	const facing =
		side ??
		sideToward([source.x + source.w / 2, source.y + source.h / 2], [target.x + target.w / 2, target.y + target.h / 2]);
	const connector = inFrame(
		store.elements,
		connectorBetween(
			store.state.defaults,
			source,
			target,
			facing,
			OPPOSITE[facing],
			connectorLike(store.elements, source.id),
		),
	);
	history.transact("Add connector", () => {
		store.add([connector]);
		store.setSelection([target.id]);
	});
	return connector;
}

/** Bind a new connector from `side` of the source to wherever a drag was dropped on `target`, as one undo step. */
export function connectToTarget(
	host: ConnectHost,
	sourceId: Id,
	target: BindTarget,
	side: Side,
): ConnectorElement | null {
	const { store, history } = host;
	const source = store.get(sourceId);
	if (!isConnectNode(source) || source.locked || target.el.id === sourceId) return null;
	const end = makeBinding(target);
	const base = newConnector(
		store.state.defaults,
		[sidePoint(source, side), [target.el.x + target.el.w / 2, target.el.y + target.el.h / 2]],
		connectorLike(store.elements, source.id),
	);
	const bound: ConnectorElement = {
		...base,
		start: { elementId: source.id, anchor: ANCHOR[side], gap: BIND_GAP },
		end,
	};
	const lookup: Lookup = (id) => store.get(id);
	const connector = inFrame(store.elements, { ...bound, ...routeConnector(bound, lookup) });
	history.transact("Add connector", () => {
		store.add([connector]);
		store.setSelection([connector.id]);
	});
	return connector;
}
