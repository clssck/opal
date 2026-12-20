import { describe, expect, test } from "bun:test";
import { createScene, type Asset, type Element, type Id } from "@opal/canvas-model";
import type { Editor } from "../src/editor";
import { createFrame, createImage } from "../src/ops";
import type { PointerInfo } from "../src/tool";
import { Store } from "../src/store";
import { SelectTool } from "../src/tools/select";
import { defaultsForTest } from "./helpers";

const d = defaultsForTest();
const asset = { id: "asset", mime: "image/png", w: 100, h: 80 } as unknown as Asset;

/** A frame at (0, 100, 400, 300): its title strip is scene y 72..100. The image straddles that top edge and the title. */
const frame = { ...createFrame({ x: 0, y: 100, w: 400, h: 300 }, d, "Board"), id: "frame" };
const image = { ...createImage(asset, { x: 40, y: 60, w: 100, h: 80 }, d), id: "image" };

const pointer = (x: number, y: number): PointerInfo => ({
	x,
	y,
	sx: x,
	sy: y,
	shift: false,
	alt: false,
	mod: false,
	pressure: 0.5,
	pointerType: "mouse",
	button: 0,
	detail: 1,
	samples: [],
});

/** The slice of the editor the select tool reads, over a real store. `edited` records every editElement call. */
function rig(elements: Element[]) {
	const store = new Store(createScene());
	store.setElements(elements);
	const edited: Id[] = [];
	const ed = {
		store,
		zoom: 1,
		isEditing: false,
		tol: (px: number) => px,
		selected: () => store.elements.filter((e) => store.state.selection.has(e.id)),
		select: (ids: Iterable<Id>) => store.setSelection(ids),
		targetsFor: (el: Element) => [el.id],
		editElement: (id: Id) => void edited.push(id),
		editNewText: () => {},
		setCursor: () => {},
		refreshOverlay: () => {},
		setGuides: () => {},
		setLive: () => {},
	};
	const tool = new SelectTool(ed as unknown as Editor);
	const click = (x: number, y: number) => {
		tool.pointerDown(pointer(x, y));
		tool.pointerUp(pointer(x, y));
	};
	return { store, tool, edited, click, selection: () => [...store.state.selection] };
}

// Both stacking orders: a frame is outline + title only, so it must lose to any element drawn over its border.
const orders: [string, Element[]][] = [
	["image above the frame", [frame, image]],
	["image below the frame", [image, frame]],
];

describe("frame border and title versus elements on top of them", () => {
	for (const [name, els] of orders) {
		test(`click on the image over the frame's top edge selects the image (${name})`, () => {
			const { click, selection } = rig(els);
			click(80, 100);
			expect(selection()).toEqual(["image"]);
		});

		test(`click on the image over the frame title selects the image (${name})`, () => {
			const { click, selection } = rig(els);
			click(80, 85);
			expect(selection()).toEqual(["image"]);
		});

		test(`double-click on the image over the frame title edits the image, not the frame (${name})`, () => {
			const { tool, edited } = rig(els);
			tool.doubleClick(pointer(80, 85));
			expect(edited).toEqual(["image"]);
		});

		test(`the frame is still picked by its title and border where the image is not (${name})`, () => {
			const { click, selection, tool, edited } = rig(els);
			click(200, 85); // title strip, right of the image
			expect(selection()).toEqual(["frame"]);
			click(300, 100); // top border, right of the image
			expect(selection()).toEqual(["frame"]);
			tool.doubleClick(pointer(200, 85));
			expect(edited).toEqual(["frame"]);
		});
	}
});
