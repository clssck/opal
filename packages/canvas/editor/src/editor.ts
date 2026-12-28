import type { RemoteUpdate } from "@opal/canvas-collab";
import {
	createScene,
	isSafeLink,
	normalizeLink,
	sceneBounds,
	type Asset,
	type Box,
	type ConnectorElement,
	type Element,
	type Id,
	type ImageElement,
	type Scene,
	type Style,
	type TableColumn,
	type TableElement,
	type Vec2,
} from "@opal/canvas-model";
import {
	Renderer,
	fitFontSize,
	linkBadgeHit,
	labelFill,
	shapeLabelRect,
	topElementAt,
	type Rect,
	loadHandFont,
	type CanvasTheme,
	themeColors,
	type OverlayItem,
	type Pt,
	type RendererOptions,
	type Viewport,
} from "@opal/canvas-render";
import {
	alignElements,
	deleteElements,
	distributeElements,
	groupElements,
	inFrame,
	reassignFrames,
	reorder,
	setLocked,
	ungroupElements,
	type Align,
	type ZOrder,
} from "./actions";
import { rerouteBound, routeConnector, type BindTarget, type Lookup } from "./binding";
import {
	CLIPBOARD_TYPE,
	cloneElements,
	importImageFile,
	parseClipboard,
	pastePayload,
	pasteText,
	serializeSelection,
	type ClipboardPayload,
} from "./clipboard";
import { handleKey } from "./shortcuts";
import { History } from "./history";
import type { IconReplacements } from "./iconreplace";
import { createImage, createTable, fitText, selectionTargets, withFrameChildren } from "./ops";
import { footprint, isConnectNode, neighbourInDirection, type ConnectNode, type Side } from "./quickconnect";
import type { ConnectOptions } from "./connect";
import { NOTE_COLORS, isNote } from "./notes";
import { Sketch, type SketchCandidate } from "./sketch";
import { guidesToOverlay, snapMoveIn, snapPointIn, type Guide, type SnapContext } from "./snap";
import { Store, patchElement, type ChangeKind, type Defaults, type ToolId } from "./store";
import { TextEditor, type EditSpec } from "./textedit";
import type { PointerInfo, Tool } from "./tool";
import { createTool } from "./tools";
import { clampZoom, fitBox, panBy, screenToScene, zoomAt } from "./viewport";

const TIDY_MS = 220;
/** Grid size `toggleGrid` uses on a board that never had a grid. */
const DEFAULT_GRID = 20;

export interface EditorOptions {
	scene?: Scene;
	renderer?: RendererOptions;
	/** In a split pane, keyboard and clipboard events belong to the focused surface only. */
	localInput?: boolean;
	/**
	 * Takes over dropped and pasted files. Without it, image files are inserted as images and
	 * everything else is ignored.
	 */
	onFiles?: (files: File[], at: Vec2) => void;
	/**
	 * Offered pasted text (not a Mewdraw clipboard payload) before it becomes a text element.
	 * Return true when the host handled it.
	 */
	onPasteText?: (text: string, at: Vec2) => boolean;
}

export interface EditorEvents {
	/** Every store change, with the kinds that changed. */
	change: ReadonlySet<ChangeKind>;
	/** Smart sketch found a likely shape but was not confident enough to apply it. */
	"sketch-candidate": SketchCandidate;
	/** Smart sketch could not read the strokes as any shape it knows; the strokes are left alone. */
	"sketch-unrecognized": SketchCandidate;
	/** In-place text editing started or ended. */
	editing: { active: boolean };
	/** The label of a shape, image or connector was changed by in-place editing and committed. */
	"label-commit": { id: Id; text: string };
	/** A link on an element was activated. Without a listener the editor opens it in a new tab itself. */
	link: { id: Id; link: string };
	/** The user asked to set the link of these elements (Cmd/Ctrl+K); the host shows the input. */
	"link-request": { ids: Id[] };
	/** A quick-connect handle was clicked: the host may offer next-step suggestions. Without a listener the editor adds a same-type node. */
	"quick-connect": { id: Id; side: Side };
	/** A quick-connect handle was dragged onto empty canvas at `at`: the host may show a picker there. Without a listener a same-type node goes there. */
	"quick-drop": { id: Id; side: Side; at: Vec2 };
	error: Error;
}

type Handlers = { [K in keyof EditorEvents]: Set<(payload: EditorEvents[K]) => void> };

const MIN_PINCH_DIST = 10;

/**
 * The framework-free whiteboard engine. It owns the store, history and renderer, turns DOM events
 * into tool gestures, and exposes commands (clipboard, grouping, ordering, alignment, zoom, image
 * insertion) for a UI to bind to.
 */
export class Editor {
	readonly store: Store;
	readonly history: History;
	readonly renderer: Renderer;
	readonly sketch: Sketch;
	private readonly textEditor: TextEditor;
	private readonly tools = new Map<ToolId, Tool>();
	private readonly handlers: Handlers = {
		change: new Set(),
		"sketch-candidate": new Set(),
		"sketch-unrecognized": new Set(),
		editing: new Set(),
		"label-commit": new Set(),
		link: new Set(),
		"link-request": new Set(),
		"quick-connect": new Set(),
		"quick-drop": new Set(),
		error: new Set(),
	};
	private readonly onFiles: EditorOptions["onFiles"];
	private readonly onPasteText: EditorOptions["onPasteText"];
	private readonly pointers = new Map<number, { x: number; y: number; type: string }>();
	private pinch: { dist: number; vp: Viewport; cx: number; cy: number } | null = null;
	private panDrag: { sx: number; sy: number; vp: Viewport } | null = null;
	private spaceDown = false;
	private guides: Guide[] = [];
	private liveIds: ReadonlySet<Id> = new Set();
	private remoteOverlay: readonly OverlayItem[] = [];
	private overlayQueued = false;
	private width = 1;
	private height = 1;
	private editingId: Id | null = null;
	private internalClip: string | null = null;
	private readonly offStore: () => void;
	private readonly disposers: (() => void)[] = [];
	private readonly resizeObs: ResizeObserver;
	private destroyed = false;
	// Pending imports and font loads must not complete in a different document.
	private inputEpoch = 0;
	private tidyAnim: (() => void) | null = null;
	private readOnlyMode = false;

	constructor(
		readonly container: HTMLElement,
		opts: EditorOptions = {},
	) {
		this.store = new Store(opts.scene ?? createScene());
		this.onFiles = opts.onFiles;
		this.onPasteText = opts.onPasteText;
		this.history = new History(this.store);
		this.renderer = new Renderer(container, opts.renderer);
		this.textEditor = new TextEditor(container);
		this.sketch = new Sketch(this);
		container.tabIndex = 0;

		this.offStore = this.store.subscribe((kinds) => {
			if (kinds.has("scene")) this.renderer.setScene(this.store.scene);
			if (kinds.has("viewport")) {
				this.renderer.setViewport(this.store.state.viewport);
				this.textEditor.setViewport(this.store.state.viewport);
			}
			if (kinds.has("tool")) this.activateTool();
			this.refreshOverlay();
			this.emit("change", kinds);
		});
		this.renderer.setScene(this.store.scene);
		this.renderer.setViewport(this.store.state.viewport, { immediate: true });

		this.resizeObs = new ResizeObserver(() => this.measure());
		this.resizeObs.observe(container);
		this.measure();
		this.bindEvents(opts.localInput ?? false);
		this.activateTool();
	}

	// ----------------------------------------------------------------------------- events

	on<K extends keyof EditorEvents>(name: K, fn: (payload: EditorEvents[K]) => void): () => void {
		const set = this.handlers[name];
		set.add(fn);
		return () => set.delete(fn);
	}

	emit<K extends keyof EditorEvents>(name: K, payload: EditorEvents[K]): void {
		for (const fn of this.handlers[name]) fn(payload);
	}

	// ----------------------------------------------------------------------------- geometry helpers

	/** Scene units per `px` screen pixels at the current zoom. */
	tol(px: number): number {
		return px / this.store.state.viewport.zoom;
	}

	get zoom(): number {
		return this.store.state.viewport.zoom;
	}

	get size(): { width: number; height: number } {
		return { width: this.width, height: this.height };
	}

	private measure(): void {
		const r = this.container.getBoundingClientRect();
		this.width = Math.max(1, r.width);
		this.height = Math.max(1, r.height);
	}

	/** Lookup into the live element list. */
	readonly lookup: Lookup = (id) => this.store.get(id);

	selected(): Element[] {
		const sel = this.store.state.selection;
		if (sel.size === 0) return [];
		return this.store.elements.filter((e) => sel.has(e.id));
	}

	// ----------------------------------------------------------------------------- patches

	/**
	 * Apply per-element patches in one store update and re-route connectors bound to patched
	 * elements (patched connectors themselves are left as given). Returns every id that changed.
	 */
	applyPatches(patches: ReadonlyMap<Id, Partial<Element>>, reroute = true): Set<Id> {
		const touched = new Set<Id>(patches.keys());
		if (patches.size === 0) return touched;
		const patched = new Map<Id, Element>();
		let next = this.store.elements.map((el) => {
			const p = patches.get(el.id);
			if (!p) return el;
			const updated = patchElement(el, p);
			patched.set(el.id, updated);
			return updated;
		});
		if (reroute) {
			// The patched elements over the store's own index: no index of the new list is built.
			const rr = rerouteBound(next, (id) => patched.get(id) ?? this.store.get(id), touched, touched);
			if (rr.size > 0) {
				next = next.map((el) => {
					const p = rr.get(el.id);
					return p ? patchElement(el, p) : el;
				});
				for (const id of rr.keys()) touched.add(id);
			}
		}
		this.store.setElements(next);
		return touched;
	}

	/** Re-route a single connector from its bindings and routing. */
	rerouteConnector(conn: ConnectorElement): ConnectorElement {
		return patchElement(conn, routeConnector(conn, this.lookup));
	}

	// ----------------------------------------------------------------------------- snapping

	/** What snapping sees now: the elements, the view (with a margin), the grid and the 6 px tolerance at this zoom. */
	snapContext(): SnapContext {
		const vp = this.store.state.viewport;
		return {
			elements: this.store.elements,
			view: { x: vp.x - 200, y: vp.y - 200, w: this.width / vp.zoom + 400, h: this.height / vp.zoom + 400 },
			grid: this.store.scene.settings.grid,
			tol: this.tol(6),
		};
	}

	/** Offset snapping a moving box to the grid, or to other elements' edges and centres. `off` disables it. */
	snapMove(box: Box, exclude: ReadonlySet<Id>, off: boolean): { dx: number; dy: number; guides: Guide[] } {
		return snapMoveIn(this.snapContext(), box, exclude, off);
	}

	/** Snap a point (shape corner, connector end) to the grid or element edges and centres. */
	snapPointTo(p: Pt, exclude: ReadonlySet<Id>, off: boolean): { point: Pt; guides: Guide[] } {
		return snapPointIn(this.snapContext(), p, exclude, off);
	}

	setGuides(guides: Guide[]): void {
		this.guides = guides;
		this.refreshOverlay();
	}

	// ----------------------------------------------------------------------------- tools & overlay

	private toolFor(id: ToolId): Tool {
		let t = this.tools.get(id);
		if (!t) {
			t = createTool(id, this);
			this.tools.set(id, t);
		}
		return t;
	}

	get tool(): Tool {
		return this.toolFor(this.store.state.tool);
	}

	private lastTool: ToolId | null = null;

	private activateTool(): void {
		if (this.lastTool && this.lastTool !== this.store.state.tool) {
			const prev = this.toolFor(this.lastTool);
			prev.cancel();
			prev.deactivate?.();
		}
		this.lastTool = this.store.state.tool;
		this.tool.activate?.();
		this.setLive([]);
		this.guides = [];
		this.setCursor(this.tool.cursor());
	}

	setTool(id: ToolId, lock = false): void {
		if (this.readOnlyMode) return;
		this.textEditor.close();
		this.store.setTool(id, lock);
	}

	/** Called by a tool after it created something: back to select unless the tool is locked. */
	finishTool(): void {
		if (!this.store.state.toolLock) this.store.setTool("select");
	}

	setLive(ids: Iterable<Id>, hideTextOf?: Id | null): void {
		const live = new Set(ids);
		if (hideTextOf) live.add(hideTextOf);
		this.liveIds = live;
		this.renderer.setLive(live, hideTextOf ?? null);
	}

	/** Elements the local user is changing right now (dragging, resizing, typing in); collaborators' changes to them wait. */
	busyIds(): ReadonlySet<Id> {
		if (this.editingId === null || this.liveIds.has(this.editingId)) return this.liveIds;
		return new Set([...this.liveIds, this.editingId]);
	}

	/** Fold collaborators' changes into the scene without touching undo history or in-progress gestures. */
	applyRemote(update: RemoteUpdate): void {
		this.store.applyRemote(update);
	}

	/** Extra overlay items from the host (collaborators' selections and laser trails), drawn with the tool's own. */
	setRemoteOverlay(items: readonly OverlayItem[]): void {
		this.remoteOverlay = items;
		this.refreshOverlay();
	}

	setCursor(cursor: string): void {
		this.container.style.cursor = this.panDrag ? "grabbing" : this.spaceDown ? "grab" : cursor;
	}

	refreshOverlay(): void {
		if (this.overlayQueued || this.destroyed) return;
		this.overlayQueued = true;
		queueMicrotask(() => {
			this.overlayQueued = false;
			if (this.destroyed) return;
			const o = this.tool.overlay();
			const items: OverlayItem[] = [...o.items, ...guidesToOverlay(this.guides), ...this.remoteOverlay];
			this.renderer.setOverlay(items, o.transient ?? []);
		});
	}

	// ----------------------------------------------------------------------------- DOM input

	private info(e: MouseEvent): PointerInfo {
		const r = this.container.getBoundingClientRect();
		const sx = e.clientX - r.left;
		const sy = e.clientY - r.top;
		const [x, y] = screenToScene(this.store.state.viewport, sx, sy);
		return {
			x,
			y,
			sx,
			sy,
			shift: e.shiftKey,
			alt: e.altKey,
			mod: e.ctrlKey || e.metaKey,
			pressure: ("pressure" in e && typeof e.pressure === "number" && e.pressure) || 0.5,
			pointerType: "pointerType" in e && typeof e.pointerType === "string" ? e.pointerType : "mouse",
			button: e.button,
			detail: e.detail,
			samples: [],
		};
	}

	private bindEvents(localInput: boolean): void {
		const c = this.container;
		const on = <K extends keyof HTMLElementEventMap>(
			el: HTMLElement,
			type: K,
			fn: (e: HTMLElementEventMap[K]) => void,
			opts?: AddEventListenerOptions,
		) => {
			el.addEventListener(type, fn, opts);
			this.disposers.push(() => el.removeEventListener(type, fn, opts));
		};
		const onWin = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) => {
			window.addEventListener(type, fn);
			this.disposers.push(() => window.removeEventListener(type, fn));
		};

		on(c, "pointerdown", (e) => this.onPointerDown(e));
		on(c, "pointermove", (e) => this.onPointerMove(e));
		on(c, "pointerup", (e) => this.onPointerUp(e));
		on(c, "pointercancel", (e) => this.onPointerUp(e));
		on(c, "dblclick", (e) => {
			const t = e.target;
			if (t && "tagName" in t && t.tagName === "TEXTAREA") return;
			this.tool.doubleClick?.(this.info(e));
		});
		on(c, "wheel", (e) => this.onWheel(e), { passive: false });
		on(c, "contextmenu", (e) => e.preventDefault());
		on(c, "dragover", (e) => e.preventDefault());
		on(c, "drop", (e) => {
			e.preventDefault();
			const files = [...(e.dataTransfer?.files ?? [])];
			if (this.readOnlyMode || files.length === 0) return;
			const r = c.getBoundingClientRect();
			this.handleFiles(files, screenToScene(this.store.state.viewport, e.clientX - r.left, e.clientY - r.top));
		});

		const target: EventTarget = localInput ? c : window;
		const input = <K extends "keydown" | "copy" | "cut" | "paste">(
			type: K,
			fn: (e: GlobalEventHandlersEventMap[K]) => void,
		) => {
			target.addEventListener(type, fn as EventListener);
			this.disposers.push(() => target.removeEventListener(type, fn as EventListener));
		};
		input("keydown", (e) => this.onKeyDown(e));
		onWin("keyup", (e) => {
			if (e.key === " " && this.spaceDown) {
				this.spaceDown = false;
				this.setCursor(this.tool.cursor());
			}
		});
		input("copy", (e) => this.onClipboardEvent(e, false));
		input("cut", (e) => this.onClipboardEvent(e, true));
		input("paste", (e) => this.onPaste(e));
		onWin("blur", () => {
			this.spaceDown = false;
		});
	}

	private editableTarget(e: Event): boolean {
		const t = e.target;
		// Compare by shape, not constructor: a popout window has its own HTMLElement.
		if (!t || !("tagName" in t)) return false;
		return (
			t.tagName === "INPUT" ||
			t.tagName === "TEXTAREA" ||
			t.tagName === "SELECT" ||
			("isContentEditable" in t && t.isContentEditable === true)
		);
	}

	private onKeyDown(e: KeyboardEvent): void {
		this.tidyAnim?.();
		if (this.editableTarget(e) || this.destroyed) return;
		if (this.readOnlyMode && !isViewKey(e)) return;
		if (e.key === " " && !this.spaceDown) {
			this.spaceDown = true;
			this.setCursor(this.tool.cursor());
			e.preventDefault();
			return;
		}
		if (handleKey(this, e)) e.preventDefault();
	}

	private onPointerDown(e: PointerEvent): void {
		this.tidyAnim?.();
		const t = e.target;
		if (t && "tagName" in t && t.tagName === "TEXTAREA") return;
		this.container.focus({ preventScroll: true });
		this.textEditor.close();
		this.container.setPointerCapture(e.pointerId);
		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
		if (e.pointerType === "touch" && this.pointers.size === 2) {
			this.tool.cancel();
			this.setLive([]);
			this.beginPinch();
			return;
		}
		if (this.pinch) return;
		if (e.button === 0 && !this.spaceDown && this.tryOpenLink(this.info(e))) return;
		if (e.button === 1 || (e.button === 0 && (this.spaceDown || this.store.state.tool === "hand"))) {
			this.panDrag = { sx: e.clientX, sy: e.clientY, vp: this.store.state.viewport };
			this.setCursor(this.tool.cursor());
			return;
		}
		if (e.button !== 0) return;
		this.tool.pointerDown(this.info(e));
	}

	private onPointerMove(e: PointerEvent): void {
		const rec = this.pointers.get(e.pointerId);
		if (rec) {
			rec.x = e.clientX;
			rec.y = e.clientY;
		}
		if (this.pinch) {
			this.updatePinch();
			return;
		}
		if (this.panDrag) {
			const d = this.panDrag;
			this.setViewport(panBy(d.vp, e.clientX - d.sx, e.clientY - d.sy));
			return;
		}
		const p = this.info(e);
		if (e.buttons === 0) {
			this.tool.hover?.(p);
			return;
		}
		const samples = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents().map((ce) => this.info(ce)) : [];
		this.tool.pointerMove({ ...p, samples });
	}

	private onPointerUp(e: PointerEvent): void {
		this.pointers.delete(e.pointerId);
		if (this.container.hasPointerCapture(e.pointerId)) this.container.releasePointerCapture(e.pointerId);
		if (this.pinch) {
			if (this.pointers.size < 2) this.pinch = null;
			return;
		}
		if (this.panDrag) {
			this.panDrag = null;
			this.setCursor(this.tool.cursor());
			return;
		}
		if (e.type === "pointercancel") {
			this.tool.cancel();
			this.setLive([]);
			return;
		}
		if (e.button === 0) this.tool.pointerUp(this.info(e));
	}

	private beginPinch(): void {
		const [a, b] = [...this.pointers.values()];
		if (!a || !b) return;
		const r = this.container.getBoundingClientRect();
		this.pinch = {
			dist: Math.max(MIN_PINCH_DIST, Math.hypot(a.x - b.x, a.y - b.y)),
			vp: this.store.state.viewport,
			cx: (a.x + b.x) / 2 - r.left,
			cy: (a.y + b.y) / 2 - r.top,
		};
	}

	private updatePinch(): void {
		const p = this.pinch;
		const [a, b] = [...this.pointers.values()];
		if (!p || !a || !b) return;
		const r = this.container.getBoundingClientRect();
		const cx = (a.x + b.x) / 2 - r.left;
		const cy = (a.y + b.y) / 2 - r.top;
		const factor = Math.max(MIN_PINCH_DIST, Math.hypot(a.x - b.x, a.y - b.y)) / p.dist;
		const zoomed = zoomAt(p.vp, p.cx, p.cy, factor);
		this.setViewport(panBy(zoomed, cx - p.cx, cy - p.cy));
	}

	private onWheel(e: WheelEvent): void {
		e.preventDefault();
		const r = this.container.getBoundingClientRect();
		const vp = this.store.state.viewport;
		if (e.ctrlKey || e.metaKey) {
			// Trackpad pinch arrives as ctrl+wheel with small fractional deltas.
			const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.01));
			this.setViewport(zoomAt(vp, e.clientX - r.left, e.clientY - r.top, factor));
			return;
		}
		const k = e.deltaMode === 1 ? 16 : 1;
		this.setViewport(
			panBy(
				vp,
				-(e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX) * k,
				e.shiftKey && e.deltaX === 0 ? 0 : -e.deltaY * k,
			),
		);
	}

	// ----------------------------------------------------------------------------- viewport commands

	setViewport(vp: Viewport): void {
		this.store.setViewport({ ...vp, zoom: clampZoom(vp.zoom) });
	}

	zoomBy(factor: number): void {
		this.setViewport(zoomAt(this.store.state.viewport, this.width / 2, this.height / 2, factor));
	}

	zoomReset(): void {
		const vp = this.store.state.viewport;
		this.setViewport(zoomAt(vp, this.width / 2, this.height / 2, 1 / vp.zoom));
	}

	zoomToFit(): void {
		const b = sceneBounds(this.store.elements);
		if (b) this.setViewport(fitBox(b, this.width, this.height));
	}

	zoomToSelection(): void {
		const b = sceneBounds(this.selected());
		if (b) this.setViewport(fitBox(b, this.width, this.height));
	}

	/** Scene point at the centre of the view. */
	viewCenter(): Pt {
		return screenToScene(this.store.state.viewport, this.width / 2, this.height / 2);
	}

	// ----------------------------------------------------------------------------- scene

	getScene(): Scene {
		return this.store.scene;
	}

	private endInput(): void {
		this.inputEpoch++;
		this.tidyAnim?.();
		this.tool.cancel();
		this.panDrag = this.pinch = null;
		this.pointers.clear();
		this.spaceDown = false;
		this.sketch.reset();
		this.textEditor.close();
	}

	/**
	 * Replace the document (new file, import, switching boards). Resets history. Restores `viewport`
	 * when given, otherwise fits the content (an empty scene returns to the origin at 100%).
	 */
	loadScene(scene: Scene, viewport?: Viewport): void {
		this.endInput();
		this.store.setScene(scene);
		this.history.clear();
		if (viewport) this.setViewport(viewport);
		else if (scene.elements.length > 0) this.zoomToFit();
		else this.setViewport({ x: 0, y: 0, zoom: 1 });
		// Placing a loaded board is not a gesture: the renderer draws it at full quality at once instead of after the settle delay.
		this.renderer.setViewport(this.store.state.viewport, { immediate: true });
	}

	get readOnly(): boolean {
		return this.readOnlyMode;
	}

	/** A read-only editor pans and zooms but changes nothing: the hand tool is forced and editing input is ignored. */
	setReadOnly(on: boolean): void {
		this.readOnlyMode = on;
		if (on) {
			this.endInput();
			this.store.setSelection([]);
		}
		this.store.setTool(on ? "hand" : "select");
	}

	/**
	 * Add every element of `scene` (with its assets) as a copy under fresh ids, its top-left at `at`
	 * (default: view centre), and select the copies. One undo step.
	 */
	insertScene(scene: Scene, at: Vec2 = this.viewCenter()): void {
		if (scene.elements.length === 0) return;
		const pasted = pastePayload(
			{ type: CLIPBOARD_TYPE, version: 1, elements: scene.elements, assets: scene.assets },
			at,
		);
		this.transact("Insert", () => {
			this.store.setElements([...this.store.elements, ...pasted.elements], {
				...this.store.scene.assets,
				...pasted.assets,
			});
			this.store.setSelection(pasted.elements.map((e) => e.id));
		});
	}

	select(ids: Iterable<Id>): void {
		this.store.setSelection(ids);
	}

	selectAll(): void {
		this.store.setSelection(this.store.elements.filter((e) => !e.locked).map((e) => e.id));
	}

	/** Ids a click on `el` selects: its whole outermost group. */
	targetsFor(el: Element): Id[] {
		return selectionTargets(this.store.elements, el);
	}

	/** Run `fn` as one undo step. */
	transact<T>(label: string, fn: () => T, key?: string): T {
		return this.history.transact(label, fn, key);
	}

	undo(): void {
		this.textEditor.close();
		this.history.undo();
	}

	redo(): void {
		this.textEditor.close();
		this.history.redo();
	}

	// ----------------------------------------------------------------------------- commands

	deleteSelection(): void {
		const ids = this.store.state.selection;
		if (ids.size === 0) return;
		const all = withFrameChildren(this.store.elements, ids);
		this.transact("Delete", () => {
			this.store.setElements(deleteElements(this.store.elements, all.size > ids.size ? new Set(ids) : ids));
			this.store.setSelection([]);
		});
	}

	duplicateSelection(offset = 16): void {
		const ids = this.store.state.selection;
		if (ids.size === 0) return;
		const all = withFrameChildren(this.store.elements, ids);
		const src = this.store.elements.filter((e) => all.has(e.id));
		this.transact("Duplicate", () => {
			const copies = cloneElements(src, offset, offset);
			this.store.add(copies);
			this.store.setSelection(copies.filter((_, i) => ids.has(src[i]!.id)).map((c) => c.id));
		});
	}

	group(): void {
		this.transact("Group", () =>
			this.store.setElements(groupElements(this.store.elements, this.store.state.selection)),
		);
	}

	ungroup(): void {
		this.transact("Ungroup", () =>
			this.store.setElements(ungroupElements(this.store.elements, this.store.state.selection)),
		);
	}

	reorder(how: ZOrder): void {
		this.transact("Reorder", () =>
			this.store.setElements(reorder(this.store.elements, this.store.state.selection, how)),
		);
	}

	align(how: Align): void {
		this.moveCommand("Align", (els, ids) => alignElements(els, ids, how));
	}

	distribute(axis: "horizontal" | "vertical"): void {
		this.moveCommand("Distribute", (els, ids) => distributeElements(els, ids, axis));
	}

	/** Apply a transform that moves elements, then re-route bound connectors. */
	private moveCommand(label: string, fn: (els: Element[], ids: ReadonlySet<Id>) => Element[]): void {
		const ids = this.store.state.selection;
		this.transact(label, () => {
			const before = this.store.elements;
			const next = fn(before, ids);
			if (next === before) return;
			const moved = new Set<Id>(next.filter((e, i) => e !== before[i]).map((e) => e.id));
			this.store.setElements(next);
			this.reroutePatchedSet(moved);
		});
	}

	/** Re-route connectors bound to `moved` (they are not themselves in `moved`). */
	reroutePatchedSet(moved: ReadonlySet<Id>): void {
		const rr = rerouteBound(this.store.elements, this.lookup, moved, moved);
		if (rr.size > 0) this.applyPatches(rr, false);
	}

	lockSelection(locked = true): void {
		this.transact(locked ? "Lock" : "Unlock", () => {
			this.store.setElements(setLocked(this.store.elements, this.store.state.selection, locked));
			if (locked) this.store.setSelection([]);
		});
	}

	unlockAll(): void {
		this.transact("Unlock all", () =>
			this.store.setElements(setLocked(this.store.elements, new Set(this.store.elements.map((e) => e.id)), false)),
		);
	}

	/** Move the selection by (dx, dy) scene units; consecutive nudges share one undo step. */
	nudge(dx: number, dy: number): void {
		const ids = withFrameChildren(this.store.elements, this.store.state.selection);
		if (ids.size === 0) return;
		this.transact(
			"Nudge",
			() => {
				const patches = new Map<Id, Partial<Element>>();
				for (const el of this.store.elements) {
					if (!ids.has(el.id)) continue;
					if (
						el.type === "connector" &&
						((el.start && !ids.has(el.start.elementId)) || (el.end && !ids.has(el.end.elementId)))
					) {
						patches.set(el.id, {
							x: el.x + dx,
							y: el.y + dy,
							start: el.start && ids.has(el.start.elementId) ? el.start : undefined,
							end: el.end && ids.has(el.end.elementId) ? el.end : undefined,
						});
					} else {
						patches.set(el.id, { x: el.x + dx, y: el.y + dy });
					}
				}
				this.applyPatches(patches);
			},
			"nudge",
		);
	}

	// ----------------------------------------------------------------------------- style

	/** Apply style changes to the selection (or to the defaults when nothing is selected). */
	setStyle(patch: Partial<Style>): void {
		const defaults = this.store.state.defaults;
		this.store.setDefaults({ style: { ...defaults.style, ...patch } });
		const ids = this.store.state.selection;
		if (ids.size === 0) return;
		this.transact(
			"Style",
			() => {
				const patches = new Map<Id, Partial<Element>>();
				for (const el of this.store.elements) {
					if (!ids.has(el.id)) continue;
					const style = { ...el.style, ...patch };
					if (el.type === "text") {
						patches.set(el.id, { style, ...fitText(el.text, style, el.autoSize ? undefined : el.w) });
					} else {
						patches.set(el.id, { style });
					}
				}
				this.applyPatches(patches);
			},
			`style:${Object.keys(patch).sort().join(",")}`,
		);
	}

	/** Set routing and arrow heads on selected connectors and on the defaults for new ones. */
	setConnectorProps(patch: Partial<Pick<Defaults, "routing" | "startHead" | "endHead">>): void {
		this.store.setDefaults(patch);
		const conns = this.selected().filter((e): e is ConnectorElement => e.type === "connector");
		if (conns.length === 0) return;
		this.transact(
			"Connector",
			() => {
				const patches = new Map<Id, Partial<Element>>();
				for (const c of conns) {
					const merged = { ...c, ...patch };
					const route = patch.routing ? routeConnector(merged, this.lookup) : {};
					patches.set(c.id, {
						...patch,
						...route,
						style: patch.routing === "elbow" && c.style.radius === 0 ? { ...c.style, radius: 10 } : c.style,
					});
				}
				this.applyPatches(patches, false);
			},
			"connector",
		);
	}

	// ----------------------------------------------------------------------------- sticky notes, links, assets

	/** Paper colour of the selected sticky notes, and of the next note drawn. */
	setNoteColor(fill: string): void {
		const paper = NOTE_COLORS.find((c) => c.fill === fill);
		if (!paper) return;
		this.store.setDefaults({ noteColor: paper.fill });
		const notes = this.selected().filter(isNote);
		if (notes.length === 0) return;
		this.transact(
			"Note colour",
			() => {
				const patches = new Map<Id, Partial<Element>>();
				for (const n of notes)
					patches.set(n.id, { style: { ...n.style, fill: paper.fill, stroke: paper.stroke, fillStyle: "solid" } });
				this.applyPatches(patches, false);
			},
			"note-colour",
		);
	}

	/**
	 * Set the link of elements, or remove it with `null`. The text is normalised (`example.com` becomes an https link);
	 * returns false, changing nothing, when it is not an acceptable link.
	 */
	setLink(ids: Iterable<Id>, link: string | null): boolean {
		if (this.readOnlyMode) return false;
		const value = link === null ? undefined : normalizeLink(link);
		if (link !== null && value === null) return false;
		const patches = new Map<Id, Partial<Element>>();
		for (const id of ids) patches.set(id, { link: value ?? undefined });
		this.transact(link === null ? "Remove link" : "Edit link", () => this.applyPatches(patches, false));
		return true;
	}

	/** Follow the link of an element. Hosts handle `link` events (in-app board links); without one it opens a new tab. */
	openLink(id: Id): void {
		const link = this.store.get(id)?.link;
		if (!link || !isSafeLink(link)) return;
		if (this.handlers.link.size > 0) this.emit("link", { id, link });
		else window.open(link, "_blank", "noopener,noreferrer");
	}

	/** Ask the host to collect a link for the selection (Cmd/Ctrl+K). False when nothing editable is selected. */
	requestLink(): boolean {
		const ids = this.selected().map((e) => e.id);
		if (this.readOnlyMode || ids.length === 0) return false;
		this.emit("link-request", { ids });
		return true;
	}

	/** A click on a link badge, or Cmd/Ctrl+click on a linked element, follows the link. True when it did. */
	private tryOpenLink(p: PointerInfo): boolean {
		const tool = this.store.state.tool;
		if (tool !== "select" && tool !== "hand") return false;
		const els = this.store.elements;
		for (let i = els.length - 1; i >= 0; i--) {
			const el = els[i]!;
			if (el.link && linkBadgeHit(el, p.x, p.y, this.tol(4))) {
				this.openLink(el.id);
				return true;
			}
		}
		if (!p.mod) return false;
		const hit = topElementAt(els, p.x, p.y, this.tol(6));
		if (!hit?.link) return false;
		this.openLink(hit.id);
		return true;
	}

	/** Swap an asset for an equivalent one (inline bytes for the uploaded copy) everywhere, history included, without an undo step. */
	replaceAsset(asset: Asset): void {
		if (!(asset.id in this.store.scene.assets)) return;
		this.history.replaceAsset(asset);
		this.store.setAssets({ ...this.store.scene.assets, [asset.id]: asset });
	}

	/** Take an image out of the scene entirely, its elements and its asset (an upload the server refused). One undo step. */
	removeImage(assetId: Asset["id"]): void {
		const shown = new Set(
			this.store.elements.filter((e) => e.type === "image" && e.assetId === assetId).map((e) => e.id),
		);
		const assets = { ...this.store.scene.assets };
		delete assets[assetId];
		this.transact("Remove image", () => {
			this.store.setElements(deleteElements(this.store.elements, shown), assets);
			this.store.setSelection([...this.store.state.selection].filter((id) => !shown.has(id)));
		});
	}

	/** Grid on at `size`, or off; the size it was used at stays in the scene settings for `toggleGrid`. */
	setGrid(size: number | null): void {
		if (size) {
			this.store.setSettings({ grid: size, gridSize: size });
			return;
		}
		const last = this.store.scene.settings.grid ?? this.store.scene.settings.gridSize;
		this.store.setSettings(last ? { grid: null, gridSize: last } : { grid: null });
	}

	/** Grid on at the last size used, or off. */
	toggleGrid(): void {
		this.setGrid(this.store.scene.settings.grid ? null : this.gridSize);
	}

	/** The grid's size, or the size `toggleGrid` turns it on at while it is off. */
	get gridSize(): number {
		const { grid, gridSize } = this.store.scene.settings;
		return grid ?? gridSize ?? DEFAULT_GRID;
	}

	setBackground(color: string): void {
		this.store.setSettings({ background: color });
	}

	setSmartSketch(on: boolean): void {
		this.store.setSmartSketch(on);
		if (!on) this.sketch.reset();
	}

	setTheme(theme: CanvasTheme): void {
		this.renderer.setTheme(theme);
		this.textEditor.color = themeColors(theme);
	}

	// ----------------------------------------------------------------------------- insertion

	/** Add an image (SVG icon or raster) centred at `at` (default: view centre) and select it. */
	insertImage(asset: Asset, opts: { at?: Vec2; w?: number; h?: number; label?: string } = {}): ImageElement {
		const k = Math.min(1, 240 / Math.max(asset.width, asset.height));
		const w = opts.w ?? Math.max(1, Math.round(asset.width * k));
		const h = opts.h ?? Math.max(1, Math.round(asset.height * k));
		const [cx, cy] = opts.at ?? this.viewCenter();
		const el = inFrame(
			this.store.elements,
			createImage(asset, { x: cx - w / 2, y: cy - h / 2, w, h }, this.store.state.defaults, opts.label),
		);
		this.transact("Insert image", () => {
			this.store.setElements([...this.store.elements, el], { ...this.store.scene.assets, [asset.id]: asset });
			this.store.setSelection([el.id]);
		});
		return el;
	}

	/**
	 * Swap images showing icons the packs dropped for their replacements (`replaced`: dropped key -> replacement key;
	 * `load` resolves a replacement key to its asset, or undefined when unavailable). Each swapped image keeps its centre
	 * and is fitted into its old box at the replacement's aspect ratio. One undo step, and an ordinary edit, so
	 * collaborators receive it. Images without a pack icon (uploads) and icons that are not dropped are untouched, and a
	 * scene without dropped icons is left as it is, which makes a second call a no-op. Returns how many images changed.
	 */
	async replaceDroppedIcons(
		replaced: IconReplacements,
		load: (key: string) => Promise<Asset | undefined>,
	): Promise<number> {
		// The planner is only needed when a board is opened, and most boards hold no dropped icon, so the first load leaves it out.
		const { neededIcons, planIconReplacements } = await import("./iconreplace");
		const keys = neededIcons(this.store.scene, replaced);
		if (keys.length === 0) return 0;
		const winners = new Map<string, Asset>();
		await Promise.all(
			keys.map(async (key) => {
				const asset = await load(key).catch(() => undefined);
				if (asset) winners.set(key, asset);
			}),
		);
		// Plan on the scene as it is after the loading, not the one the loading started from.
		const plan = planIconReplacements(this.store.scene, replaced, winners);
		if (!plan) return 0;
		this.transact("Replace icons", () => {
			this.store.setAssets({ ...this.store.scene.assets, ...plan.assets });
			this.applyPatches(plan.patches);
		});
		return plan.patches.size;
	}

	/** Add an ERD table at `at` (default: view centre) and select it. */
	insertTable(name: string, columns: TableColumn[], at?: Vec2): TableElement {
		const [cx, cy] = at ?? this.viewCenter();
		const el = inFrame(this.store.elements, createTable(cx - 100, cy - 40, name, columns, this.store.state.defaults));
		this.transact("Insert table", () => {
			this.store.add([el]);
			this.store.setSelection([el.id]);
		});
		return el;
	}

	// ----------------------------------------------------------------------------- clipboard

	private onClipboardEvent(e: ClipboardEvent, cut: boolean): void {
		if (this.readOnlyMode || this.editableTarget(e) || this.store.state.selection.size === 0 || !e.clipboardData)
			return;
		e.preventDefault();
		const text = serializeSelection(
			this.store.scene,
			withFrameChildren(this.store.elements, this.store.state.selection),
		);
		this.internalClip = text;
		e.clipboardData.setData("text/plain", text);
		if (cut) this.deleteSelection();
	}

	private onPaste(e: ClipboardEvent): void {
		if (this.readOnlyMode || this.editableTarget(e) || !e.clipboardData) return;
		e.preventDefault();
		const files = [...e.clipboardData.files];
		if (files.length > 0) {
			this.handleFiles(files, this.viewCenter());
			return;
		}
		const text = e.clipboardData.getData("text/plain");
		if (text && !text.startsWith('{"type":"mewdraw/clipboard"') && this.onPasteText?.(text, this.viewCenter())) return;
		this.pasteText(text);
	}

	/** Copy the selection to the system clipboard (and the in-app buffer). */
	async copy(): Promise<void> {
		const ids = this.store.state.selection;
		if (ids.size === 0) return;
		const text = serializeSelection(this.store.scene, withFrameChildren(this.store.elements, ids));
		this.internalClip = text;
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			// Permission denied: the in-app buffer still serves paste.
		}
	}

	async cut(): Promise<void> {
		await this.copy();
		this.deleteSelection();
	}

	/** Paste text: a Mewdraw payload becomes elements, anything else a text element. Defaults to the in-app buffer. */
	pasteText(text?: string, at: Vec2 = this.viewCenter()): void {
		const raw = text && text.trim() !== "" ? text : this.internalClip;
		if (!raw) return;
		const payload: ClipboardPayload | null = parseClipboard(raw);
		if (payload) {
			if (payload.elements.length === 0) return;
			const pasted = pastePayload(payload, at);
			this.transact("Paste", () => {
				this.store.setElements([...this.store.elements, ...pasted.elements], {
					...this.store.scene.assets,
					...pasted.assets,
				});
				this.store.setSelection(pasted.elements.map((e) => e.id));
			});
			return;
		}
		const el = inFrame(this.store.elements, pasteText(raw, at, this.store.state.defaults));
		this.transact("Paste text", () => {
			this.store.add([el]);
			this.store.setSelection([el.id]);
		});
	}

	/** Hand dropped or pasted files to the host's `onFiles`, or insert the image files itself. */
	private handleFiles(files: File[], at: Vec2): void {
		if (this.onFiles) this.onFiles(files, at);
		else void this.pasteFiles(files, at);
	}

	async pasteFiles(files: readonly File[], at: Vec2): Promise<void> {
		if (this.destroyed || this.readOnlyMode) return;
		const epoch = this.inputEpoch;
		for (const file of files) {
			if (!file.type.startsWith("image/")) continue;
			try {
				const img = await importImageFile(file);
				if (epoch !== this.inputEpoch) return;
				this.insertImage(img.asset, { at, w: img.w, h: img.h });
			} catch (err) {
				this.emit("error", err instanceof Error ? err : new Error(String(err)));
			}
		}
	}

	// ----------------------------------------------------------------------------- text editing

	get isEditing(): boolean {
		return this.textEditor.active;
	}

	private async openEditor(spec: EditSpec, hideId: Id | null): Promise<void> {
		if (this.destroyed || this.readOnlyMode) return;
		if (spec.style.fontFamily === "hand") {
			const epoch = this.inputEpoch;
			await loadHandFont();
			if (epoch !== this.inputEpoch) return;
		}
		this.editingId = hideId;
		this.setLive(hideId ? [hideId] : [], hideId);
		this.emit("editing", { active: true });
		this.textEditor.open(
			{
				...spec,
				onCommit: (text) => {
					this.editingId = null;
					this.setLive([]);
					this.emit("editing", { active: false });
					spec.onCommit(text);
					this.container.focus({ preventScroll: true });
				},
			},
			this.store.state.viewport,
		);
	}

	/** Start typing a new free text element at (x, y); it is created on commit when non-empty. */
	editNewText(x: number, y: number): void {
		const d = this.store.state.defaults;
		const style: Style = {
			...d.style,
			textAlign: "left",
			verticalAlign: "top",
			fill: "transparent",
			fillStyle: "none",
		};
		void this.openEditor(
			{
				text: "",
				rect: () => ({ x, y, w: 40, h: style.fontSize * 1.25 }),
				style,
				multiline: true,
				grow: true,
				onCommit: (text) => {
					if (text.trim() === "") return;
					const el = inFrame(this.store.elements, pasteText(text, [x, y], d));
					this.transact("Add text", () => {
						this.store.add([el]);
						this.store.setSelection([el.id]);
					});
					this.finishTool();
				},
			},
			null,
		);
	}

	/** Edit the text of an element in place: free text, a shape/image/connector label, a table cell or a frame name. */
	editElement(id: Id, at?: Pt): void {
		const el = this.store.get(id);
		if (!el) return;
		const edit = (
			text: string,
			spec: Omit<EditSpec, "text" | "onCommit">,
			commit: (t: string) => Partial<Element> | null,
			label: string,
		) => {
			void this.openEditor(
				{
					...spec,
					text,
					onCommit: (t) => {
						const patch = commit(t);
						if (patch) this.transact(label, () => this.applyPatches(new Map([[id, patch]])));
					},
				},
				id,
			);
		};
		const cur = () => this.store.get(id) ?? el;
		switch (el.type) {
			case "text":
				edit(
					el.text,
					{ rect: () => cur(), style: el.style, multiline: true, grow: el.autoSize },
					(t) => {
						if (t.trim() === "") {
							this.transact("Delete text", () =>
								this.store.setElements(deleteElements(this.store.elements, new Set([id]))),
							);
							return null;
						}
						return t === el.text ? null : { text: t, ...fitText(t, el.style, el.autoSize ? undefined : el.w) };
					},
					"Edit text",
				);
				return;
			case "shape":
			case "image":
			case "connector": {
				void this.beginLabelEdit(el);
				return;
			}
			case "frame": {
				edit(
					el.name,
					{
						rect: () => ({ x: cur().x, y: cur().y - 24, w: Math.max(80, cur().w), h: 20 }),
						style: { ...el.style, fontFamily: "sans", textAlign: "left", verticalAlign: "top" },
						size: 14,
						multiline: false,
						grow: true,
					},
					(t) => ({ name: t.trim() || "Frame" }),
					"Rename frame",
				);
				return;
			}
			case "table": {
				const t = el;
				const row = at ? Math.floor((at[1] - t.y - 34) / Math.max(1, (t.h - 34) / Math.max(1, t.columns.length))) : -1;
				if (row < 0 || row >= t.columns.length) {
					edit(
						t.name,
						{
							rect: () => ({ x: cur().x + 10, y: cur().y, w: cur().w - 20, h: 34 }),
							style: { ...t.style, textAlign: "left", verticalAlign: "middle" },
							weight: 700,
							multiline: false,
							grow: false,
						},
						(s) => ({ name: s.trim() || t.name }),
						"Rename table",
					);
					return;
				}
				const col = t.columns[row]!;
				const rowH = (t.h - 34) / t.columns.length;
				edit(
					col.dataType ? `${col.name} ${col.dataType}` : col.name,
					{
						rect: () => ({ x: cur().x + 38, y: cur().y + 34 + row * rowH, w: cur().w - 48, h: rowH }),
						style: { ...t.style, textAlign: "left", verticalAlign: "middle" },
						size: Math.max(10, Math.min(t.style.fontSize - 2, rowH - 8)),
						multiline: false,
						grow: false,
					},
					(s) => {
						const [name, ...rest] = s.trim().split(/\s+/);
						if (!name) return null;
						const columns = t.columns.map((c, i) =>
							i === row ? { ...c, name, dataType: rest.join(" ") || undefined } : c,
						);
						return { columns };
					},
					"Edit column",
				);
				return;
			}
			default:
				return;
		}
	}

	private async beginLabelEdit(
		el: Element & { label?: { text: string; position?: "center" | "below" | "above" } },
	): Promise<void> {
		const id = el.id;
		const cur = () => this.store.get(id) ?? el;
		const rectFor = (): { x: number; y: number; w: number; h: number } => {
			const e = cur();
			if (e.type === "connector") {
				const pts = e.points.map(([px, py]) => [e.x + px, e.y + py] as const);
				const mid = pts[Math.floor(pts.length / 2)]!;
				const prev = pts[Math.floor((pts.length - 1) / 2)]!;
				const cx = (mid[0] + prev[0]) / 2;
				const cy = (mid[1] + prev[1]) / 2;
				return { x: cx - 100, y: cy - 12, w: 200, h: 24 };
			}
			if (e.type === "image")
				return {
					x: e.x - Math.max(0, (120 - e.w) / 2),
					y: e.y + e.h + 6,
					w: Math.max(e.w, 120),
					h: e.style.fontSize * 1.25,
				};
			return labelRect(e);
		};
		const style: Style =
			cur().type === "connector"
				? { ...cur().style, textAlign: "center", verticalAlign: "middle" }
				: cur().type === "image"
					? { ...cur().style, textAlign: "center", verticalAlign: "top" }
					: cur().style;
		await this.openEditor(
			{
				text: el.label?.text ?? "",
				rect: rectFor,
				style,
				multiline: true,
				grow: false,
				slack: el.type === "shape" && !isNote(el),
				on: el.type === "shape" ? labelFill(style) : undefined,
				// Tab commits the label and continues the flow with the next node to the right (Shift+Tab: below).
				onTab:
					el.type === "connector"
						? undefined
						: (shift) => void this.addConnected(id, shift ? "down" : "right", { edit: true }),
				// A sticky note shrinks its text as you type so it always stays on the paper.
				fit: isNote(el)
					? (text) =>
							fitFontSize(
								text || " ",
								{ family: style.fontFamily, size: style.fontSize, wrapWidth: rectFor().w },
								rectFor().h,
							)
					: undefined,
				onCommit: (text) => {
					const label = text.trim() === "" ? undefined : { ...el.label, text };
					if (label?.text === el.label?.text) return;
					this.transact("Edit label", () => this.applyPatches(new Map<Id, Partial<Element>>([[id, { label }]])));
					if (label) this.emit("label-commit", { id, text: label.text });
				},
			},
			id,
		);
	}

	/** Edit the label of the single selected element (Enter / F2). Returns true when an editor opened. */
	editSelection(): boolean {
		const sel = this.selected();
		if (sel.length !== 1) return false;
		this.editElement(sel[0]!.id);
		return true;
	}

	// ----------------------------------------------------------------------------- quick connect, flow, tidy

	/**
	 * Fetch the code behind tidy, connecting nodes and Smart sketch, so the first use of each does not wait for the
	 * network. They are loaded on first use otherwise; a failed fetch here is retried then.
	 */
	warm(): void {
		void import("./layout").catch(() => undefined);
		void import("./connect").catch(() => undefined);
		void this.sketch.warm();
	}

	/** Run `run` with a lazily loaded module. A failed fetch is reported through the `error` event; a destroyed or read-only editor does nothing. */
	private async withModule<M, R>(load: () => Promise<M>, run: (module: M) => R, none: R): Promise<R> {
		const epoch = this.inputEpoch;
		let module: M;
		try {
			module = await load();
		} catch (err) {
			this.emit("error", err instanceof Error ? err : new Error(String(err)));
			return none;
		}
		return epoch !== this.inputEpoch || this.destroyed || this.readOnlyMode ? none : run(module);
	}

	/**
	 * Add a node beside `sourceId` on `side` with a bound connector, as one undo step, and pan to show it.
	 * `edit` starts typing its label at once.
	 */
	async addConnected(
		sourceId: Id,
		side: Side,
		opts: ConnectOptions & { edit?: boolean } = {},
	): Promise<ConnectNode | null> {
		if (this.readOnlyMode) return null;
		return this.withModule(
			() => import("./connect"),
			({ connectNew }) => {
				const made = connectNew(this, sourceId, side, opts);
				if (!made) return null;
				this.reveal(footprint(made.node));
				if (opts.edit) this.editElement(made.node.id);
				return made.node;
			},
			null,
		);
	}

	/** Connect two existing nodes with a bound connector. */
	async connectTo(sourceId: Id, targetId: Id, side?: Side): Promise<boolean> {
		if (this.readOnlyMode) return false;
		return this.withModule(
			() => import("./connect"),
			({ connectExisting }) => connectExisting(this, sourceId, targetId, side) !== null,
			false,
		);
	}

	/** A handle drag ended on a node: bind a connector from the handle's side to where it was dropped. */
	connectBound(sourceId: Id, target: BindTarget, side: Side): void {
		if (this.readOnlyMode) return;
		void this.withModule(
			() => import("./connect"),
			({ connectToTarget }) => connectToTarget(this, sourceId, target, side),
			null,
		);
	}

	/** A quick-connect handle was clicked. The host offers suggestions (`quick-connect`); without one a same-type node is added. */
	quickClick(id: Id, side: Side): void {
		this.store.setSelection([id]);
		if (this.handlers["quick-connect"].size > 0) this.emit("quick-connect", { id, side });
		else void this.addConnected(id, side, { edit: true });
	}

	/** A handle was dragged onto empty canvas. The host shows its picker (`quick-drop`); without one a same-type node goes there. */
	quickDrop(id: Id, side: Side, at: Vec2): void {
		if (this.handlers["quick-drop"].size > 0) this.emit("quick-drop", { id, side, at });
		else void this.addConnected(id, side, { at, edit: true });
	}

	/** Tab / Shift+Tab: add the next connected node on `side` of the single selected node and edit its label. */
	connectSelection(side: Side): boolean {
		const sel = this.selected();
		const only = sel.length === 1 ? sel[0] : undefined;
		if (!isConnectNode(only) || only.locked || this.readOnlyMode) return false;
		void this.addConnected(only.id, side, { edit: true });
		return true;
	}

	/** Alt+arrow: move the selection to the node connected on `side`. */
	selectNeighbour(side: Side): boolean {
		const sel = this.store.state.selection;
		if (sel.size !== 1) return false;
		const next = neighbourInDirection(this.store.elements, [...sel][0]!, side);
		const el = next ? this.store.get(next) : undefined;
		if (!el) return false;
		this.select([el.id]);
		this.reveal(footprint(el));
		return true;
	}

	/**
	 * Arrange the connected nodes the selection touches (the whole board when nothing is selected) as a left-to-right
	 * flow. Positions animate (unless reduced motion is asked for) and the result is one undo step.
	 */
	async tidy(opts: { animate?: boolean } = {}): Promise<boolean> {
		if (this.readOnlyMode) return false;
		this.tidyAnim?.();
		return this.withModule(
			() => import("./layout"),
			({ planTidy, tidyNow, tidyStep }) => {
				this.tidyAnim?.();
				const plan = planTidy(this.store.elements, this.store.state.selection);
				if (!plan) return false;
				const animate =
					opts.animate ??
					(typeof requestAnimationFrame === "function" &&
						!window.matchMedia("(prefers-reduced-motion: reduce)").matches);
				if (!animate) return tidyNow(this, plan);
				const before = this.history.snapshot();
				const start = performance.now();
				let frame = 0;
				const finish = (): void => {
					window.cancelAnimationFrame(frame);
					this.tidyAnim = null;
					this.store.setElements(tidyStep(this.store.elements, plan, 1));
					this.history.commit("Tidy layout", before);
				};
				const tick = (now: number): void => {
					const t = Math.min(1, (now - start) / TIDY_MS);
					if (t >= 1) {
						finish();
						return;
					}
					this.store.setElements(tidyStep(this.store.elements, plan, 1 - (1 - t) ** 3));
					frame = window.requestAnimationFrame(tick);
				};
				this.tidyAnim = finish;
				frame = window.requestAnimationFrame(tick);
				return true;
			},
			false,
		);
	}

	/** Pan the least that brings `box` into view with a margin. */
	private reveal(box: Box): void {
		const vp = this.store.state.viewport;
		const m = 48 / vp.zoom;
		const w = this.width / vp.zoom;
		const h = this.height / vp.zoom;
		const shift = (lo: number, hi: number, viewLo: number, viewSize: number): number =>
			lo < viewLo + m ? lo - m - viewLo : hi > viewLo + viewSize - m ? hi + m - (viewLo + viewSize) : 0;
		const dx = shift(box.x, box.x + box.w, vp.x, w);
		const dy = shift(box.y, box.y + box.h, vp.y, h);
		if (dx !== 0 || dy !== 0) this.setViewport({ ...vp, x: vp.x + dx, y: vp.y + dy });
	}

	// ----------------------------------------------------------------------------- export

	/** Ids for the export dialog's "selection only" choice. */
	selectionIds(): Id[] {
		return [...this.store.state.selection];
	}

	// ----------------------------------------------------------------------------- lifecycle

	/** Called by tools to set frames after a drag. */
	reassignFramesFor(ids: ReadonlySet<Id>): void {
		const next = reassignFrames(this.store.elements, ids);
		if (next !== this.store.elements) this.store.setElements(next);
	}

	destroy(): void {
		this.destroyed = true;
		this.endInput();
		for (const d of this.disposers) d();
		this.offStore();
		this.resizeObs.disconnect();
		this.renderer.dispose();
	}
}

/** Keys a read-only editor still honours: zoom and fit. */
function isViewKey(e: KeyboardEvent): boolean {
	const mod = e.metaKey || e.ctrlKey;
	if (mod) return ["0", "=", "+", "-"].includes(e.key);
	return e.key === "!" || e.key === "@" || (e.shiftKey && (e.code === "Digit1" || e.code === "Digit2"));
}

/** Label layout rectangle of an element in scene space (unrotated). */
function labelRect(e: Element): Rect {
	const r =
		e.type === "shape"
			? shapeLabelRect(e.shape, e.w, e.h)
			: { x: 8, y: 8, w: Math.max(0, e.w - 16), h: Math.max(0, e.h - 16) };
	return { x: e.x + r.x, y: e.y + r.y, w: r.w, h: r.h };
}
