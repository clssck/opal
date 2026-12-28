import { currentDocument, makeElement } from "@opal/dom";
import type { Style } from "@opal/canvas-model";
import { fontString, layoutText, LINE_HEIGHT, textInk, type Rect, type Viewport } from "@opal/canvas-render";

/** What to edit and how to lay the editing surface out. */
export interface EditSpec {
	text: string;
	/** Scene-space layout rectangle; re-read on every reposition so it tracks zoom and pan. */
	rect: () => Rect;
	style: Style;
	/** Font size in scene units (differs from `style.fontSize` for table cells and frame names). */
	size?: number;
	weight?: 400 | 700;
	/** Enter inserts a newline (true) or commits (false). */
	multiline: boolean;
	/** The box grows to fit the text instead of wrapping at the rect's width. */
	grow: boolean;
	/** Wrap like a shape label, which may run slightly into its padding. */
	slack?: boolean;
	/** Solid fill behind the text, so the text colour matches what the canvas paints on it. */
	on?: string;
	/** Font size for the current text, for boxes whose text shrinks to fit (sticky notes). Takes over from `size`. */
	fit?(text: string): number;
	/** Called on every input so the owner can resize its element live. */
	onInput?(text: string): void;
	onCommit(text: string): void;
	/** Tab (Shift+Tab) commits the text and hands over to the owner, e.g. to continue a flow with the next node. Without it Tab is left alone. */
	onTab?(shift: boolean): void;
}

/**
 * A textarea laid over the canvas for in-place editing. It is positioned in screen space from the
 * scene rectangle, uses the element's font scaled by the zoom, and commits on blur, Escape or
 * Cmd/Ctrl+Enter.
 */
export class TextEditor {
	private ta: HTMLTextAreaElement | null = null;
	private spec: EditSpec | null = null;
	private vp: Viewport = { x: 0, y: 0, zoom: 1 };
	private closing = false;
	/** Style values last written to the textarea by `layout`. */
	private applied: Record<string, string> = {};
	/** Maps the text colour to what the canvas shows (the dim theme); the textarea must match it. */
	color: ((color: string) => string) | undefined;

	constructor(private readonly container: HTMLElement) {}

	get active(): boolean {
		return this.ta !== null;
	}

	/** Open the editor; any editor already open commits first. */
	open(spec: EditSpec, vp: Viewport): void {
		this.close();
		this.spec = spec;
		this.applied = {};
		this.vp = vp;
		const ink = textInk(this.color, spec.style.textColor, spec.on);
		const ta = makeElement(currentDocument(), "textarea");
		ta.value = spec.text;
		ta.spellcheck = false;
		ta.wrap = "off";
		Object.assign(ta.style, {
			position: "absolute",
			margin: "0",
			padding: "0",
			border: "none",
			outline: "1.5px dashed rgba(91,108,255,0.7)",
			outlineOffset: "3px",
			background: "transparent",
			resize: "none",
			overflow: "hidden",
			whiteSpace: "pre",
			color: ink,
			textAlign: spec.style.textAlign,
			zIndex: "20",
			caretColor: ink,
		});
		ta.addEventListener("input", () => {
			this.layout();
			this.spec?.onInput?.(ta.value);
		});
		ta.addEventListener("keydown", (e) => {
			e.stopPropagation();
			if (
				e.key === "Escape" ||
				(e.key === "Enter" && (e.metaKey || e.ctrlKey || (!this.spec?.multiline && !e.shiftKey)))
			) {
				e.preventDefault();
				this.close();
			} else if (e.key === "Tab" && this.spec?.onTab) {
				e.preventDefault();
				const spec = this.spec;
				this.close();
				spec.onTab?.(e.shiftKey);
			}
		});
		ta.addEventListener("blur", () => this.close());
		ta.addEventListener("pointerdown", (e) => e.stopPropagation());
		ta.addEventListener("wheel", (e) => e.stopPropagation());
		this.ta = ta;
		this.container.append(ta);
		this.layout();
		ta.focus();
		ta.select();
	}

	/** Re-place the textarea after a viewport change. */
	setViewport(vp: Viewport): void {
		this.vp = vp;
		this.layout();
	}

	private layout(): void {
		const { ta, spec } = this;
		if (!ta || !spec) return;
		const rect = spec.rect();
		const size = spec.fit ? spec.fit(ta.value) : (spec.size ?? spec.style.fontSize);
		const z = this.vp.zoom;
		const lay = layoutText(ta.value || " ", {
			family: spec.style.fontFamily,
			size,
			weight: spec.weight ?? 400,
			wrapWidth: spec.grow ? 0 : rect.w,
			slack: spec.slack,
		});
		// A line that uses the slack needs a textarea that wide, or the browser would wrap it.
		const width = spec.grow ? Math.max(lay.width + 4, 8) : lay.width > rect.w ? lay.width + 1 : rect.w;
		const height = Math.max(lay.height, size * LINE_HEIGHT);
		let x = rect.x;
		if (width !== rect.w) {
			if (spec.style.textAlign === "center") x = rect.x + (rect.w - width) / 2;
			else if (spec.style.textAlign === "right") x = rect.x + rect.w - width;
		}
		const y =
			spec.grow || spec.style.verticalAlign === "top"
				? rect.y
				: spec.style.verticalAlign === "bottom"
					? rect.y + rect.h - height
					: rect.y + (rect.h - height) / 2;
		const wrap = spec.grow ? "off" : "soft";
		if (ta.wrap !== wrap) ta.wrap = wrap;
		// Only changed properties are written: a rewrite of an equal value still invalidates the textarea's style and costs a recalculation per keystroke.
		const css: Record<string, string> = {
			font: fontString(spec.style.fontFamily, size * z, spec.weight ?? 400),
			lineHeight: `${size * LINE_HEIGHT * z}px`,
			left: `${(x - this.vp.x) * z}px`,
			top: `${(y - this.vp.y) * z}px`,
			width: `${width * z}px`,
			height: `${height * z}px`,
			whiteSpace: spec.grow ? "pre" : "pre-wrap",
		};
		for (const key in css) {
			if (this.applied[key] !== css[key]) {
				this.applied[key] = css[key]!;
				(ta.style as unknown as Record<string, string>)[key] = css[key]!;
			}
		}
	}

	/** Commit and remove the editor. Safe to call when nothing is open. */
	close(): void {
		const { ta, spec } = this;
		if (!ta || !spec || this.closing) return;
		this.closing = true;
		const text = ta.value;
		this.ta = null;
		this.spec = null;
		ta.remove();
		this.closing = false;
		spec.onCommit(text);
	}
}
