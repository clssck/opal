import { applyRemote, type RemoteUpdate } from "@opal/canvas-collab";
import {
	DEFAULT_STYLE,
	createScene,
	type ArrowHead,
	type Asset,
	type Element,
	type Id,
	type Routing,
	type Scene,
	type Style,
} from "@opal/canvas-model";
import type { Viewport } from "@opal/canvas-render";
import { NOTE_COLORS } from "./notes";

export type ToolId =
	| "select"
	| "hand"
	| "eraser"
	| "text"
	| "frame"
	| "freedraw"
	| "connector"
	| "line"
	| "table"
	| "rectangle"
	| "ellipse"
	| "diamond"
	| "triangle"
	| "parallelogram"
	| "hexagon"
	| "cylinder"
	| "document"
	| "cloud"
	| "note";

/** What changed; subscribers can filter to avoid redundant work. */
export type ChangeKind = "scene" | "selection" | "viewport" | "tool" | "settings" | "history";

/** Style and connector settings applied to newly created elements and edited when nothing is selected. */
export interface Defaults {
	style: Style;
	routing: Routing;
	startHead: ArrowHead;
	endHead: ArrowHead;
	/** Paper colour (fill of a `NOTE_COLORS` entry) of the next sticky note. */
	noteColor: string;
}

export interface EditorState {
	scene: Scene;
	selection: ReadonlySet<Id>;
	viewport: Viewport;
	tool: ToolId;
	/** Keep the tool after drawing instead of returning to select. */
	toolLock: boolean;
	smartSketch: boolean;
	defaults: Defaults;
}

export type Listener = (kinds: ReadonlySet<ChangeKind>) => void;

/**
 * What new elements are drawn with: clean lines (roughness 0) and the sans font. Hand-drawn and the hand font stay one
 * click away in the style panel. This is deliberately not `DEFAULT_STYLE`, which is the base that stored styles are
 * written against (roughness 1, hand font): moving that would restyle every existing board and file.
 */
export function defaultDefaults(): Defaults {
	return {
		style: { ...DEFAULT_STYLE, roughness: 0, fontFamily: "sans" },
		routing: "elbow",
		startHead: "none",
		endHead: "arrow",
		noteColor: NOTE_COLORS[0].fill,
	};
}

/** Apply a patch to an element immutably, bumping its version so render caches notice. */
export function patchElement<E extends Element>(el: E, patch: Partial<E>): E {
	return { ...el, ...patch, version: el.version + 1 };
}

/**
 * Single source of truth: the scene, selection, viewport, tool and defaults. Every mutation
 * produces new objects (elements are never edited in place), bumps `version` on the elements it
 * touches and notifies subscribers once per synchronous batch.
 */
export class Store {
	state: EditorState;
	/** Increments on every change; handy as a `useSyncExternalStore` snapshot. */
	rev = 0;
	private readonly listeners = new Set<Listener>();
	private pending = new Set<ChangeKind>();
	private queued = false;
	private indexCache: { elements: Element[]; map: Map<Id, Element> } | null = null;

	constructor(scene: Scene = createScene()) {
		this.state = {
			scene,
			selection: new Set(),
			viewport: { x: 0, y: 0, zoom: 1 },
			tool: "select",
			toolLock: false,
			smartSketch: false,
			defaults: defaultDefaults(),
		};
	}

	subscribe(fn: Listener): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	private emit(kind: ChangeKind): void {
		this.rev++;
		this.pending.add(kind);
		if (this.queued) return;
		this.queued = true;
		queueMicrotask(() => this.flush());
	}

	/** Deliver pending notifications now (tests, or code that must observe the change synchronously). */
	flush(): void {
		this.queued = false;
		if (this.pending.size === 0) return;
		const kinds = this.pending;
		this.pending = new Set();
		for (const l of this.listeners) l(kinds);
	}

	get scene(): Scene {
		return this.state.scene;
	}

	get elements(): Element[] {
		return this.state.scene.elements;
	}

	byId(): Map<Id, Element> {
		const elements = this.state.scene.elements;
		if (this.indexCache?.elements !== elements) {
			this.indexCache = { elements, map: new Map(elements.map((e) => [e.id, e])) };
		}
		return this.indexCache.map;
	}

	get(id: Id): Element | undefined {
		return this.byId().get(id);
	}

	// ----------------------------------------------------------------------- scene

	/** Replace the element list (and optionally assets). Does not touch history; see `History`. */
	setElements(elements: Element[], assets?: Record<Id, Asset>): void {
		const scene = { ...this.state.scene, elements, assets: assets ?? this.state.scene.assets };
		this.state = { ...this.state, scene };
		this.emit("scene");
	}

	setScene(scene: Scene): void {
		this.state = { ...this.state, scene, selection: new Set() };
		this.emit("scene");
		this.emit("selection");
	}

	setSettings(patch: Partial<Scene["settings"]>): void {
		const scene = { ...this.state.scene, settings: { ...this.state.scene.settings, ...patch } };
		this.state = { ...this.state, scene };
		this.emit("scene");
	}

	/** Replace the slide deck (undefined clears it). Not part of undo history. */
	setPresentation(presentation: Scene["presentation"]): void {
		const { presentation: _old, ...rest } = this.state.scene;
		const scene: Scene = presentation ? { ...rest, presentation } : rest;
		this.state = { ...this.state, scene };
		this.emit("scene");
		this.emit("settings");
	}

	/** Patch elements by id. `patch` may depend on the current element. Unknown ids are ignored. */
	update(ids: Iterable<Id>, patch: (el: Element) => Partial<Element> | null): void {
		const want = ids instanceof Set ? ids : new Set(ids);
		if (want.size === 0) return;
		let changed = false;
		const next = this.state.scene.elements.map((el) => {
			if (!want.has(el.id)) return el;
			const p = patch(el);
			if (!p) return el;
			changed = true;
			return patchElement(el, p);
		});
		if (changed) this.setElements(next);
	}

	add(els: Element[]): void {
		if (els.length > 0) this.setElements([...this.state.scene.elements, ...els]);
	}

	remove(ids: Iterable<Id>): void {
		const gone = new Set(ids);
		if (gone.size === 0) return;
		this.setElements(this.state.scene.elements.filter((e) => !gone.has(e.id)));
		if ([...this.state.selection].some((id) => gone.has(id))) {
			this.setSelection([...this.state.selection].filter((id) => !gone.has(id)));
		}
	}

	/**
	 * Fold changes received from collaborators into the scene: replace, insert, remove and reorder elements. Not part of
	 * undo history (see `History`, which restores only what a step changed), and the selection drops removed ids.
	 */
	applyRemote(update: RemoteUpdate): void {
		const elements = applyRemote(this.state.scene.elements, update);
		if (elements === this.state.scene.elements) return;
		this.setElements(elements);
		if (update.removed.length > 0 && this.state.selection.size > 0) {
			const live = new Set(elements.map((e) => e.id));
			const kept = [...this.state.selection].filter((id) => live.has(id));
			if (kept.length !== this.state.selection.size) this.setSelection(kept);
		}
	}

	setAssets(assets: Record<Id, Asset>): void {
		this.state = { ...this.state, scene: { ...this.state.scene, assets } };
		this.emit("scene");
	}

	// ----------------------------------------------------------------------- selection / view / tool

	setSelection(ids: Iterable<Id>): void {
		const next = new Set(ids);
		const cur = this.state.selection;
		if (next.size === cur.size && [...next].every((id) => cur.has(id))) return;
		this.state = { ...this.state, selection: next };
		this.emit("selection");
	}

	setViewport(viewport: Viewport): void {
		this.state = { ...this.state, viewport };
		this.emit("viewport");
	}

	setTool(tool: ToolId, lock = false): void {
		if (this.state.tool === tool && this.state.toolLock === lock) return;
		this.state = { ...this.state, tool, toolLock: lock };
		this.emit("tool");
	}

	setSmartSketch(on: boolean): void {
		this.state = { ...this.state, smartSketch: on };
		this.emit("settings");
	}

	setDefaults(patch: Partial<Defaults>): void {
		this.state = { ...this.state, defaults: { ...this.state.defaults, ...patch } };
		this.emit("settings");
	}

	/** Mark an out-of-band change (history stack size) so UI can refresh undo/redo buttons. */
	touch(kind: ChangeKind): void {
		this.emit(kind);
	}
}
