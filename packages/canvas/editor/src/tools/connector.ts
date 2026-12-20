import { localToScene, ACCENT, type OverlayItem, type Pt } from "@opal/canvas-render";
import type { ConnectorElement, Element, Id, Vec2 } from "@opal/canvas-model";
import { inFrame } from "../actions";
import { findBindTarget, makeBinding, routeConnector, type BindTarget } from "../binding";
import type { Editor } from "../editor";
import { createConnector } from "../ops";
import type { PointerInfo, Tool, ToolOverlay } from "../tool";

const CLICK_PX = 4;
const PORTS: readonly Vec2[] = [
	[0.5, 0],
	[1, 0.5],
	[0.5, 1],
	[0, 0.5],
];

type Phase = "idle" | "drag" | "armed";

/**
 * Draws connectors. Press on a shape (or empty canvas), drag, release on another shape to bind both
 * ends; or click once and click again. The hovered target is outlined and shows its connection
 * ports. With `plain` set it draws bare lines (no heads, straight) instead.
 */
export class ConnectorTool implements Tool {
	private phase: Phase = "idle";
	private start: Pt = [0, 0];
	private startTarget: BindTarget | null = null;
	private end: Pt = [0, 0];
	private endTarget: BindTarget | null = null;
	private downScreen: Pt = [0, 0];
	private hovered: BindTarget | null = null;

	constructor(
		private readonly ed: Editor,
		private readonly plain: boolean,
	) {}

	cursor(): string {
		return "crosshair";
	}

	private target(p: PointerInfo, exclude?: Id): BindTarget | null {
		return findBindTarget(
			this.ed.store.elements,
			[p.x, p.y],
			this.ed.tol(10),
			exclude ? new Set([exclude]) : undefined,
		);
	}

	private place(p: PointerInfo, target: BindTarget | null): Pt {
		return target ? [p.x, p.y] : this.ed.snapPointTo([p.x, p.y], new Set(), p.mod).point;
	}

	pointerDown(p: PointerInfo): void {
		if (this.phase === "armed") {
			this.pointerMove(p);
			this.finish();
			return;
		}
		this.startTarget = this.target(p);
		this.start = this.place(p, this.startTarget);
		this.end = this.start;
		this.endTarget = null;
		this.downScreen = [p.sx, p.sy];
		this.phase = "drag";
	}

	pointerMove(p: PointerInfo): void {
		if (this.phase === "idle") return;
		this.endTarget =
			this.target(p, this.startTarget?.el.id) ??
			(this.startTarget && Math.hypot(p.sx - this.downScreen[0], p.sy - this.downScreen[1]) < 24
				? null
				: this.target(p));
		this.end = this.place(p, this.endTarget);
		this.ed.refreshOverlay();
	}

	pointerUp(p: PointerInfo): void {
		if (this.phase === "drag") {
			if (Math.hypot(p.sx - this.downScreen[0], p.sy - this.downScreen[1]) < CLICK_PX) {
				this.phase = "armed";
				this.ed.refreshOverlay();
				return;
			}
			this.pointerMove(p);
			this.finish();
		}
	}

	hover(p: PointerInfo): void {
		if (this.phase === "armed") {
			this.pointerMove(p);
			return;
		}
		const t = this.target(p);
		if (t?.el.id !== this.hovered?.el.id) {
			this.hovered = t;
			this.ed.refreshOverlay();
		}
	}

	/** The connector for the current drag, routed through its bindings. */
	private build(): ConnectorElement {
		const d = this.ed.store.state.defaults;
		const over = this.plain ? ({ routing: "straight", startHead: "none", endHead: "none" } as const) : {};
		const base = createConnector([this.start, this.end], d, over);
		const bound: ConnectorElement = { ...base, start: makeBinding(this.startTarget), end: makeBinding(this.endTarget) };
		const route = routeConnector(bound, this.ed.lookup);
		return { ...bound, ...route };
	}

	private finish(): void {
		const ed = this.ed;
		const moved = Math.hypot(this.end[0] - this.start[0], this.end[1] - this.start[1]);
		const built = moved > ed.tol(4) || this.endTarget ? this.build() : null;
		const el = built && inFrame(ed.store.elements, built);
		this.reset();
		if (!el) return;
		ed.transact("Add connector", () => {
			ed.store.add([el]);
			ed.select([el.id]);
		});
		ed.finishTool();
	}

	private reset(): void {
		this.phase = "idle";
		this.startTarget = null;
		this.endTarget = null;
		this.ed.refreshOverlay();
	}

	cancel(): void {
		if (this.phase !== "idle") this.reset();
	}

	overlay(): ToolOverlay {
		const items: OverlayItem[] = [];
		const targets = [this.phase === "idle" ? this.hovered : this.endTarget, this.startTarget].filter(
			(t): t is BindTarget => !!t,
		);
		for (const t of targets) {
			items.push({ kind: "outline", id: t.el.id, stroke: "rgba(91,108,255,0.8)", width: 3 });
			if (t.el.type !== "table") {
				for (const a of PORTS) {
					const [x, y] = localToScene(t.el, a[0] * t.el.w, a[1] * t.el.h);
					const active = t.anchor && t.anchor[0] === a[0] && t.anchor[1] === a[1];
					items.push({
						kind: "handle",
						x,
						y,
						shape: "circle",
						size: active ? 9 : 6,
						fill: active ? ACCENT : "#ffffff",
					});
				}
			}
		}
		if (this.phase === "idle") return { items };
		const transient: Element[] = [this.build()];
		return { items, transient };
	}
}
