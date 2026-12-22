/**
 * Canonical Mewdraw scene model.
 *
 * Every importer converts into this model and every exporter converts out of
 * it, so it is deliberately a superset of what Excalidraw and draw.io can
 * express for flowcharts, architecture diagrams and ERDs:
 * - Excalidraw maps nearly 1:1 (shapes, bound text labels, bound arrows,
 *   freedraw, images, frames, groups, roughness/fill styles).
 * - draw.io maps shapes to vertices, connectors to edges with source/target,
 *   frames to containers, and table elements to its table shapes.
 *
 * Geometry is in scene units (CSS pixels at zoom 1), y grows downward.
 * Array order of `Scene.elements` is z-order, back to front.
 */

export type Id = string;
export type Vec2 = readonly [x: number, y: number];

/** Hex color `#rrggbb` / `#rrggbbaa`, or `transparent`. */
export type Color = string;

export type FillStyle = "none" | "solid" | "hachure" | "cross-hatch" | "zigzag";
export type StrokeStyle = "solid" | "dashed" | "dotted";
/** 0 = clean/architect, 1 = artist (default sketchy), 2 = cartoonist. Same scale as Excalidraw. */
export type Roughness = 0 | 1 | 2;
export type FontFamily = "hand" | "sans" | "mono";
export type TextAlign = "left" | "center" | "right";
export type VerticalAlign = "top" | "middle" | "bottom";

export interface Style {
	stroke: Color;
	fill: Color;
	fillStyle: FillStyle;
	strokeWidth: number;
	strokeStyle: StrokeStyle;
	roughness: Roughness;
	/** Corner radius for rect-like shapes, scene units; 0 is sharp. */
	radius: number;
	/** 0..1 */
	opacity: number;
	fontFamily: FontFamily;
	fontSize: number;
	textColor: Color;
	textAlign: TextAlign;
	verticalAlign: VerticalAlign;
}

/** Text attached to an element. Styling comes from the owning element's `style`. */
export interface Label {
	text: string;
	/** Where the label sits relative to its owner. Images default to `below`; everything else to `center`. */
	position?: "center" | "below" | "above";
}

export interface ElementBase {
	id: Id;
	/**
	 * Box before rotation. For linear elements (connector, freedraw), (x, y) is the first point and
	 * (w, h) is the size of the points' bounding box, which may extend left of or above (x, y);
	 * use `unrotatedBox` / `elementBounds` instead of reading these fields as a rectangle.
	 */
	x: number;
	y: number;
	w: number;
	h: number;
	/** Rotation in radians around the box center. */
	angle: number;
	style: Style;
	/** Group ids, innermost first (Excalidraw convention). */
	groupIds: Id[];
	/** Containing frame, if any. */
	frameId?: Id;
	locked: boolean;
	link?: string;
	/** Monotonic per-element edit counter; renderers cache derived geometry by (id, version). */
	version: number;
	/** Opaque extension data preserved through round-trips (maps to Excalidraw customData). */
	data?: Record<string, unknown>;
}

export type ShapeKind =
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

export interface ShapeElement extends ElementBase {
	type: "shape";
	shape: ShapeKind;
	label?: Label;
}

export interface TextElement extends ElementBase {
	type: "text";
	text: string;
	/** When true the box grows with the text; when false text wraps to `w`. */
	autoSize: boolean;
}

export type ArrowHead =
	| "none"
	| "arrow"
	| "triangle"
	| "triangle-outline"
	| "dot"
	| "circle-outline"
	| "bar"
	| "diamond"
	| "diamond-outline"
	/** Crow's foot (ERD) cardinalities. */
	| "one"
	| "many"
	| "one-only"
	| "zero-or-one"
	| "one-or-many"
	| "zero-or-many";

export interface Binding {
	elementId: Id;
	/**
	 * Fixed attachment point as fractions of the target's box (0..1, before rotation).
	 * Absent means floating: the endpoint sits where the segment toward the other end crosses the outline.
	 */
	anchor?: Vec2;
	/** Gap between the endpoint and the target outline, scene units. */
	gap: number;
}

export type Routing = "straight" | "elbow" | "curved";

export interface ConnectorElement extends ElementBase {
	type: "connector";
	/** Points relative to (x, y). First point is always [0, 0]. At least two points. */
	points: Vec2[];
	routing: Routing;
	start?: Binding;
	end?: Binding;
	startHead: ArrowHead;
	endHead: ArrowHead;
	label?: Label;
}

export interface FreedrawElement extends ElementBase {
	type: "freedraw";
	/** Points relative to (x, y). */
	points: Vec2[];
	/** Pen pressure per point, 0..1; empty when the device reported none. */
	pressures: number[];
}

export interface ImageElement extends ElementBase {
	type: "image";
	assetId: Id;
	label?: Label;
}

export interface FrameElement extends ElementBase {
	type: "frame";
	name: string;
}

export interface TableColumn {
	name: string;
	dataType?: string;
	key?: "pk" | "fk" | "pk-fk";
	nullable?: boolean;
	note?: string;
}

/** ERD entity/table. Connectors attach to a specific row via `Binding.anchor` (y fraction of the row center). */
export interface TableElement extends ElementBase {
	type: "table";
	name: string;
	schema?: string;
	columns: TableColumn[];
}

export type Element =
	ShapeElement | TextElement | ConnectorElement | FreedrawElement | ImageElement | FrameElement | TableElement;

export type ElementType = Element["type"];

export interface Asset {
	id: Id;
	mime: "image/svg+xml" | "image/png" | "image/jpeg" | "image/webp" | "image/gif";
	/**
	 * SVG markup for `image/svg+xml`, otherwise a `data:` URL. Absent once the bytes live on the server
	 * (`src` and `hash` are set instead); offline or not yet uploaded assets keep their data.
	 */
	data?: string;
	/** Server copy of the bytes: `/api/boards/<boardId>/assets/<hash>`. Exporters and the renderer fetch it. */
	src?: string;
	/** SHA-256 (hex) of the bytes; set for uploaded images, and by the editor on images still waiting to upload. */
	hash?: string;
	/** Intrinsic size in pixels. */
	width: number;
	height: number;
	/** Set when the asset came from an icon pack (`assets/packs`). */
	source?: { iconKey: string; packId: string; license: string };
}

/** An asset that carries its own bytes (imports, exports, offline or not yet uploaded images). */
export type InlineAsset = Asset & { data: string };

export interface SceneSettings {
	background: Color;
	/** Grid size in scene units, or null when the grid is off. */
	grid: number | null;
	/** Size the grid was last used at, kept while `grid` is null so turning it back on restores it. */
	gridSize?: number;
}

/** Reveal effect of one animation step. */
export type StepEffect = "fade" | "appear";

/** One animation step: these elements stay hidden until the step is reached. */
export interface SlideStep {
	ids: Id[];
	effect: StepEffect;
}

/** A slide shows one frame. Steps reveal elements in order; step 0 shows everything not in any step. */
export interface Slide {
	frameId: Id;
	notes?: string;
	steps?: SlideStep[];
}

/** Slide deck built from frames, in presentation order. Exporters of other formats ignore it. */
export interface Presentation {
	slides: Slide[];
}

export interface Scene {
	kind: "mewdraw";
	version: 1;
	elements: Element[];
	assets: Record<Id, Asset>;
	settings: SceneSettings;
	presentation?: Presentation;
}
