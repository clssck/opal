import type { Element } from "@opal/canvas-model";
import type { OverlayItem } from "@opal/canvas-render";

/** A pointer sample in both coordinate spaces, with the modifier keys at that moment. */
export interface PointerInfo {
	/** Scene coordinates. */
	x: number;
	y: number;
	/** Container-relative CSS pixels. */
	sx: number;
	sy: number;
	shift: boolean;
	alt: boolean;
	/** Ctrl or Cmd. */
	mod: boolean;
	pressure: number;
	pointerType: string;
	button: number;
	/** Click count of the originating event (2 on a double click). */
	detail: number;
	/** Coalesced move events since the previous one, oldest first (freedraw uses them for smooth ink). */
	samples: readonly PointerInfo[];
}

export interface ToolOverlay {
	items: OverlayItem[];
	/** Elements that are not in the scene yet (the shape or stroke being drawn). */
	transient?: Element[];
}

/** A modal behaviour of the pointer. One instance per tool lives as long as the editor. */
export interface Tool {
	cursor(): string;
	pointerDown(p: PointerInfo): void;
	pointerMove(p: PointerInfo): void;
	pointerUp(p: PointerInfo): void;
	/** Pointer moved with no button pressed. */
	hover?(p: PointerInfo): void;
	doubleClick?(p: PointerInfo): void;
	/** Abort the gesture in progress (Escape, tool switch, second touch). */
	cancel(): void;
	overlay(): ToolOverlay;
	/** The tool just became active. */
	activate?(): void;
	deactivate?(): void;
}
