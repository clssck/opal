import { describe, expect, test } from "bun:test";
import { DEFAULT_STYLE, createScene, type Element, type ShapeElement } from "@opal/canvas-model";
import {
	MIN_FIT_FONT_SIZE,
	buildDrawable,
	exportSvg,
	fitFontSize,
	layoutText,
	linkBadgeHit,
	linkBadgeRect,
	shapeLabelRect,
	type TextOp,
} from "../src";

const note = (text: string, over: Partial<ShapeElement> = {}): ShapeElement => ({
	id: "n1",
	type: "shape",
	shape: "note",
	x: 100,
	y: 50,
	w: 160,
	h: 160,
	angle: 0,
	style: { ...DEFAULT_STYLE, roughness: 0, fontSize: 24, fontFamily: "sans" },
	groupIds: [],
	locked: false,
	version: 1,
	label: { text },
	...over,
});

const textOp = (el: Element): TextOp => buildDrawable(el).ops.find((o): o is TextOp => o.kind === "text")!;

describe("sticky note text fitting", () => {
	test("short text keeps the note's font size", () => {
		expect(textOp(note("Ship it")).size).toBe(24);
	});

	test("long text shrinks until it fits the paper, wrapped", () => {
		const long =
			"Remember to book the venue, invite the whole team, order food and send the agenda a week before the offsite. ".repeat(
				3,
			);
		const el = note(long);
		const op = textOp(el);
		expect(op.size).toBeLessThan(24);
		expect(op.size).toBeGreaterThanOrEqual(MIN_FIT_FONT_SIZE);
		const rect = shapeLabelRect("note", el.w, el.h);
		expect(op.lines.length).toBeGreaterThan(1);
		expect(op.lines.length * op.lineHeight).toBeLessThanOrEqual(rect.h + 0.001);
		// One size larger would not have fit: the chosen size is the largest that does.
		expect(layoutText(long, { family: "sans", size: op.size + 1, wrapWidth: rect.w }).height).toBeGreaterThan(rect.h);
	});

	test("a bigger note gives the same text a bigger size", () => {
		const long = "word ".repeat(120);
		const small = textOp(note(long)).size;
		const large = textOp(note(long, { w: 320, h: 320 })).size;
		expect(large).toBeGreaterThan(small);
	});

	test("only notes shrink: the same text in a rectangle keeps its size", () => {
		const rect = note("word ".repeat(120), { shape: "rectangle" });
		expect(textOp(rect).size).toBe(24);
	});

	test("fitFontSize never goes below the minimum", () => {
		expect(fitFontSize("x ".repeat(5000), { family: "sans", size: 24, wrapWidth: 100 }, 20)).toBe(MIN_FIT_FONT_SIZE);
	});
});

describe("link badge", () => {
	const linked = (over: Partial<ShapeElement> = {}): ShapeElement => ({
		...note("hi", { shape: "rectangle", w: 120, h: 80 }),
		link: "https://example.com",
		...over,
	});

	test("a linked element draws a badge and covers it in its bounds; an unlinked one does not", () => {
		const plain = buildDrawable(linked({ link: undefined }));
		const withBadge = buildDrawable(linked());
		expect(withBadge.ops.length).toBe(plain.ops.length + 2);
		const r = linkBadgeRect(linked());
		expect(withBadge.bounds.x + withBadge.bounds.w).toBeGreaterThanOrEqual(r.x + r.w);
		expect(withBadge.bounds.y).toBeLessThanOrEqual(r.y);
	});

	test("hit-testing follows the element, including rotation", () => {
		const el = linked();
		const r = linkBadgeRect(el);
		const centre: [number, number] = [el.x + r.x + r.w / 2, el.y + r.y + r.h / 2];
		expect(linkBadgeHit(el, centre[0], centre[1], 0)).toBe(true);
		expect(linkBadgeHit(el, el.x + el.w / 2, el.y + el.h / 2, 0)).toBe(false);
		expect(linkBadgeHit({ ...el, link: undefined }, centre[0], centre[1], 0)).toBe(false);

		// Rotated a quarter turn clockwise about the box centre: the badge moves with it.
		const turned = linked({ angle: Math.PI / 2 });
		const cx = turned.x + turned.w / 2;
		const cy = turned.y + turned.h / 2;
		const dx = centre[0] - cx;
		const dy = centre[1] - cy;
		expect(linkBadgeHit(turned, cx - dy, cy + dx, 0)).toBe(true);
		expect(linkBadgeHit(turned, centre[0], centre[1], 0)).toBe(false);
	});

	test("a changed link redraws: the drawable cache sees a link edit", () => {
		const a = buildDrawable(linked({ link: undefined }));
		const b = buildDrawable(linked());
		expect(b).not.toBe(a);
	});

	test("exported pictures carry no badge", () => {
		const scene = createScene();
		scene.elements.push(linked());
		const withLink = exportSvg(scene, { background: false });
		scene.elements[0] = linked({ link: undefined });
		expect(withLink).toBe(exportSvg(scene, { background: false }));
	});
});
