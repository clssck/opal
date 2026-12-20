/**
 * Places elements a hand-written file gave no position, and routes connectors it gave no route.
 * Nodes are laid out with the editor's tidy layout (layers along the arrows, loose nodes in rows); frames wrap
 * their members; annotations go in a row below the drawing.
 */
import { routeConnector } from "@opal/canvas-editor";
import { planTidy } from "@opal/canvas-editor/layout";
import {
	elementBounds,
	normalizeLinear,
	sceneBounds,
	type ConnectorElement,
	type Element,
	type Id,
} from "@opal/canvas-model";

const START_GAP = 80;
const FRAME_PAD = 32;
const FRAME_TITLE = 48;
const ANNOTATION_GAP = 60;
const ANNOTATION_ROW = 900;

export interface PlaceInput {
	elements: Element[];
	/** Elements whose `at` was missing. */
	unplaced: ReadonlySet<Id>;
	/** Frames whose `size` was missing: they wrap their members. */
	fitFrames: ReadonlySet<Id>;
	/** Connectors whose `route` was missing. */
	unrouted: ReadonlySet<Id>;
}

const isNode = (el: Element): boolean => el.type === "shape" || el.type === "image" || el.type === "table";

/** Returns the elements with positions filled in and connectors routed. */
export function autoPlace({ elements, unplaced, fitFrames, unrouted }: PlaceInput): Element[] {
	let els = elements.slice();
	const index = (): Map<Id, Element> => new Map(els.map((e) => [e.id, e]));
	const set = (id: Id, patch: Partial<Element>): void => {
		els = els.map((e) => (e.id === id ? ({ ...e, ...patch } as Element) : e));
	};

	const connectedIds = new Set<Id>();
	for (const c of els) {
		if (c.type !== "connector") continue;
		if (c.start) connectedIds.add(c.start.elementId);
		if (c.end) connectedIds.add(c.end.elementId);
	}

	if (unplaced.size > 0) {
		const placedBounds = sceneBounds(
			els.filter((e) => !unplaced.has(e.id) && e.type !== "connector" && !(e.type === "frame" && fitFrames.has(e.id))),
		);
		const startX = placedBounds ? placedBounds.x + placedBounds.w + START_GAP : 0;
		const startY = placedBounds ? placedBounds.y : 0;

		const layoutIds = new Set(
			els
				.filter((e) => unplaced.has(e.id) && (isNode(e) || (e.type === "text" && connectedIds.has(e.id))))
				.map((e) => e.id),
		);
		const sub = els
			.filter(
				(e) =>
					layoutIds.has(e.id) ||
					(e.type === "connector" &&
						e.start &&
						e.end &&
						layoutIds.has(e.start.elementId) &&
						layoutIds.has(e.end.elementId)),
			)
			.map((e) => (layoutIds.has(e.id) ? ({ ...e, x: 0, y: 0 } as Element) : e));
		const plan = sub.length > 0 ? planTidy(sub, new Set()) : null;
		const staged = new Map<Id, [number, number]>();
		let minX = Infinity;
		let minY = Infinity;
		for (const id of layoutIds) {
			const p = plan?.to.get(id) ?? [0, 0];
			staged.set(id, [p[0], p[1]]);
			minX = Math.min(minX, p[0]);
			minY = Math.min(minY, p[1]);
		}
		for (const [id, p] of staged) set(id, { x: p[0] - minX + startX, y: p[1] - minY + startY });

		// Frames that wrap their members.
		const lookup = index();
		for (const f of els) {
			if (f.type !== "frame" || !unplaced.has(f.id)) continue;
			const members = els.filter(
				(m) =>
					m.frameId === f.id &&
					m.type !== "connector" &&
					lookup.has(m.id) &&
					!(unplaced.has(m.id) && !layoutIds.has(m.id)),
			);
			const box = sceneBounds(members);
			if (box) {
				const w = fitFrames.has(f.id) ? box.w + FRAME_PAD * 2 : f.w;
				const h = fitFrames.has(f.id) ? box.h + FRAME_PAD + FRAME_TITLE : f.h;
				set(f.id, { x: box.x - FRAME_PAD, y: box.y - FRAME_TITLE, w, h });
			}
		}

		// Everything else without a position: a row of annotations below the drawing.
		const rest = els.filter(
			(e) =>
				unplaced.has(e.id) &&
				e.type !== "connector" &&
				!layoutIds.has(e.id) &&
				!(e.type === "frame" && els.some((m) => m.frameId === e.id && m.type !== "connector")),
		);
		if (rest.length > 0) {
			const all = sceneBounds(els.filter((e) => e.type !== "connector" && !rest.includes(e)));
			let x = all ? all.x : 0;
			const top = all ? all.y + all.h + ANNOTATION_GAP : 0;
			let y = top;
			let rowH = 0;
			const originX = x;
			for (const e of rest) {
				if (x > originX && x - originX + e.w > ANNOTATION_ROW) {
					x = originX;
					y += rowH + ANNOTATION_GAP / 2;
					rowH = 0;
				}
				set(e.id, { x, y });
				x += e.w + ANNOTATION_GAP / 2;
				rowH = Math.max(rowH, e.h);
			}
		}
	}

	if (unrouted.size > 0) {
		const lookup = index();
		for (const c of els.filter((e): e is ConnectorElement => e.type === "connector" && unrouted.has(e.id))) {
			const s = c.start && lookup.get(c.start.elementId);
			const e = c.end && lookup.get(c.end.elementId);
			if (!s || !e) continue;
			const sb = elementBounds(s);
			const eb = elementBounds(e);
			const seed = normalizeLinear([
				[sb.x + sb.w / 2, sb.y + sb.h / 2],
				[eb.x + eb.w / 2, eb.y + eb.h / 2],
			]);
			const conn: ConnectorElement = { ...c, ...seed };
			set(
				c.id,
				routeConnector(conn, (id) => lookup.get(id)),
			);
		}
	}
	return els;
}
