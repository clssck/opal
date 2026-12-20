import { describe, expect, test } from "bun:test";
import {
	beautify,
	LEVEL_TOLERANCE_DEG,
	LINE_FORCED_STEP_DEG,
	LINE_SNAP_STEP_DEG,
	LINE_SNAP_TOLERANCE_DEG,
	recognize,
	REGULAR_TOLERANCE,
} from "../src";
import type { Point, Recognition } from "../src";
import { generate, Rng } from "./synth";
import { DEG, diamond, ellipse, jitter, rectangle, segment, wobblyCircle } from "./strokes";

const angleOf = (p: readonly Point[]): number => Math.atan2(p[1]![1] - p[0]![1], p[1]![0] - p[0]![0]) / DEG;
const lengthOf = (p: readonly Point[]): number => Math.hypot(p[1]![0] - p[0]![0], p[1]![1] - p[0]![1]);
const centreOf = (b: Recognition["box"]): Point => [b.x + b.w / 2, b.y + b.h / 2];

/** Recognise, require a confident verdict of `kind`, and beautify. */
function clean(strokes: Point[][], kind: Recognition["kind"], force = false): { raw: Recognition; out: Recognition } {
	const raw = recognize(strokes);
	expect(raw.kind).toBe(kind);
	expect(raw.confidence).toBeGreaterThanOrEqual(0.75);
	return { raw, out: beautify(raw, { force }) };
}

describe("thresholds", () => {
	test("are the documented values", () => {
		expect(REGULAR_TOLERANCE).toBe(0.1);
		expect(LEVEL_TOLERANCE_DEG).toBe(10);
		expect(LINE_SNAP_TOLERANCE_DEG).toBe(8);
		expect(LINE_SNAP_STEP_DEG).toBe(45);
		expect(LINE_FORCED_STEP_DEG).toBe(15);
	});
});

describe("ellipse", () => {
	test("a wobbly near-circle becomes a circle about the same centre", () => {
		const { raw, out } = clean([ellipse(new Rng(11), { cx: 400, cy: 300, a: 100, b: 92, amp: 4 })], "ellipse");
		expect(raw.box.w).not.toBe(raw.box.h);
		expect(out.box.w).toBe(out.box.h);
		expect(out.box.angle).toBe(0);
		const [rx, ry] = centreOf(raw.box);
		const [cx, cy] = centreOf(out.box);
		expect(cx).toBeCloseTo(rx, 9);
		expect(cy).toBeCloseTo(ry, 9);
		expect(out.box.w).toBeCloseTo((raw.box.w + raw.box.h) / 2, 9);
	});

	test("the owner's circle (radius 90, 5-lobe ±6 wobble, 8% squashed) is a confident ellipse locally and comes out a circle", () => {
		for (const [samples, phase] of [
			[64, 0],
			[128, 0.7],
			[360, 2],
		] as const) {
			const { out } = clean([wobblyCircle(400, 300, samples, phase)], "ellipse");
			expect(out.box.w).toBe(out.box.h);
			expect(out.box.angle).toBe(0);
			expect(out.box.w).toBeGreaterThan(165);
			expect(out.box.w).toBeLessThan(185);
			expect(centreOf(out.box)[0]).toBeCloseTo(400, 0);
			expect(centreOf(out.box)[1]).toBeCloseTo(300, 0);
		}
	});

	test("a clear oval stays an oval", () => {
		const { raw, out } = clean([ellipse(new Rng(12), { cx: 300, cy: 300, a: 130, b: 75 })], "ellipse");
		expect(out.box.w).toBe(raw.box.w);
		expect(out.box.h).toBe(raw.box.h);
		expect(Math.max(out.box.w, out.box.h) / Math.min(out.box.w, out.box.h)).toBeGreaterThan(1.5);
	});

	test("the circle cut-off is 10% of the longer side", () => {
		const make = (w: number, h: number) =>
			beautify({ kind: "ellipse", confidence: 1, alternatives: [], box: { x: 0, y: 0, w, h, angle: 0 } });
		expect(make(100, 91).box.w).toBe(make(100, 91).box.h);
		expect(make(100, 89).box).toEqual({ x: 0, y: 0, w: 100, h: 89, angle: 0 });
	});

	test("a tilted oval within 10 degrees is levelled, one at 25 degrees keeps its tilt", () => {
		const level = clean([ellipse(new Rng(13), { cx: 300, cy: 300, a: 130, b: 70, tilt: 7 * DEG })], "ellipse");
		expect(Math.abs(level.raw.box.angle)).toBeGreaterThan(3 * DEG);
		expect(level.out.box.angle).toBe(0);
		const tilted = clean([ellipse(new Rng(14), { cx: 300, cy: 300, a: 130, b: 70, tilt: 25 * DEG })], "ellipse");
		expect(tilted.out.box.angle).toBe(tilted.raw.box.angle);
		expect(Math.abs(tilted.out.box.angle / DEG - 25)).toBeLessThan(5);
	});

	test("Shift forces a circle from a clear oval", () => {
		const raw = recognize([ellipse(new Rng(15), { cx: 300, cy: 300, a: 130, b: 75 })]);
		expect(raw.kind).toBe("ellipse");
		const out = beautify(raw, { force: true });
		expect(out.box.w).toBe(out.box.h);
		expect(out.box.w).toBeCloseTo((raw.box.w + raw.box.h) / 2, 9);
		expect(out.box.angle).toBe(0);
	});
});

describe("rectangle", () => {
	test("a near-square becomes a square about the same centre", () => {
		const { raw, out } = clean([rectangle(new Rng(21), 300, 250, 200, 187)], "rectangle");
		expect(out.box.w).toBe(out.box.h);
		expect(out.box.angle).toBe(0);
		expect(centreOf(out.box)[0]).toBeCloseTo(centreOf(raw.box)[0], 9);
		expect(centreOf(out.box)[1]).toBeCloseTo(centreOf(raw.box)[1], 9);
	});

	test("a clear rectangle stays a rectangle", () => {
		const { raw, out } = clean([rectangle(new Rng(22), 300, 250, 220, 120)], "rectangle");
		expect(out.box.w).toBe(raw.box.w);
		expect(out.box.h).toBe(raw.box.h);
	});

	test("7 degrees of tilt becomes level, 25 degrees stays", () => {
		const slight = clean([rectangle(new Rng(23), 300, 250, 220, 120, 7 * DEG)], "rectangle");
		expect(Math.abs(slight.raw.box.angle / DEG - 7)).toBeLessThan(3);
		expect(slight.out.box.angle).toBe(0);
		expect(slight.out.box.w).toBe(slight.raw.box.w);
		expect(slight.out.box.h).toBe(slight.raw.box.h);

		const clearly = clean([rectangle(new Rng(24), 300, 250, 220, 120, 25 * DEG)], "rectangle");
		expect(clearly.out.box.angle).toBe(clearly.raw.box.angle);
		expect(Math.abs(clearly.out.box.angle / DEG - 25)).toBeLessThan(4);
	});

	test("the level cut-off is 10 degrees", () => {
		const make = (deg: number) =>
			beautify({
				kind: "rectangle",
				confidence: 1,
				alternatives: [],
				box: { x: 0, y: 0, w: 200, h: 100, angle: deg * DEG },
			}).box.angle;
		expect(make(9.9)).toBe(0);
		expect(make(-9.9)).toBe(0);
		expect(make(10.5)).toBeCloseTo(10.5 * DEG, 12);
		expect(Object.is(make(-4), 0)).toBe(true);
	});

	test("Shift forces a square from a clear rectangle", () => {
		const { raw, out } = clean([rectangle(new Rng(25), 300, 250, 220, 120)], "rectangle", true);
		expect(out.box.w).toBe(out.box.h);
		expect(out.box.w).toBeCloseTo((raw.box.w + raw.box.h) / 2, 9);
	});
});

describe("diamond", () => {
	test("a near-regular diamond gets equal diagonals and a slight tilt is levelled", () => {
		const { out } = clean([diamond(new Rng(31), 300, 250, 190, 176, 6 * DEG)], "diamond");
		expect(out.box.w).toBe(out.box.h);
		expect(out.box.angle).toBe(0);
	});

	test("a tall diamond tilted 25 degrees keeps its tilt and proportions", () => {
		const { raw, out } = clean([diamond(new Rng(32), 300, 250, 120, 240, 25 * DEG)], "diamond");
		expect(out.box).toEqual(raw.box);
	});
});

describe("triangle", () => {
	const vertices = (cx: number, cy: number, w: number, h: number, tilt: number): Point[] =>
		(
			[
				[0, -h / 2],
				[w / 2, h / 2],
				[-w / 2, h / 2],
			] as Point[]
		).map((p): Point => [
			cx + p[0] * Math.cos(tilt) - p[1] * Math.sin(tilt),
			cy + p[0] * Math.sin(tilt) + p[1] * Math.cos(tilt),
		]);
	const outline = (rng: Rng, v: Point[]): Point[] => {
		const pts: Point[] = [];
		for (let e = 0; e < 3; e++) {
			const [p, q] = [v[e]!, v[(e + 1) % 3]!];
			for (let i = 0; i < 40; i++) pts.push([p[0] + ((q[0] - p[0]) * i) / 40, p[1] + ((q[1] - p[1]) * i) / 40]);
		}
		pts.push(v[0]!);
		return jitter(rng, pts, 0.6);
	};

	test("a base within 10 degrees of level is levelled and the vertices turn with it", () => {
		const raw = recognize([outline(new Rng(41), vertices(300, 250, 200, 160, 6 * DEG))]);
		expect(raw.kind).toBe("triangle");
		const out = beautify(raw);
		expect(out.box.angle).toBe(0);
		// Two vertices share the base's y once it is level.
		const ys = out.points!.map((p) => p[1]).sort((a, b) => a - b);
		expect(ys[2]! - ys[1]!).toBeLessThan(3);
		expect(out.points).toHaveLength(3);
	});

	test("an apex-down triangle with a slightly crooked base keeps the half turn", () => {
		const raw = recognize([outline(new Rng(42), vertices(300, 250, 200, 160, Math.PI + 5 * DEG))]);
		expect(raw.kind).toBe("triangle");
		expect(Math.abs(beautify(raw).box.angle)).toBeCloseTo(Math.PI, 9);
	});

	test("a triangle tilted 30 degrees keeps its tilt", () => {
		const raw = recognize([outline(new Rng(43), vertices(300, 250, 200, 160, 30 * DEG))]);
		expect(raw.kind).toBe("triangle");
		expect(beautify(raw).box.angle).toBe(raw.box.angle);
	});
});

describe("lines and arrows", () => {
	test("a line 43 degrees off horizontal becomes exactly 45, keeping length and midpoint", () => {
		const { raw, out } = clean([segment(new Rng(51), [100, 100], 43, 260)], "line");
		expect(out.points).toHaveLength(2);
		const [a, b] = out.points!;
		expect(b![0] - a![0]).toBeCloseTo(b![1] - a![1], 9);
		expect(lengthOf(out.points!)).toBeCloseTo(lengthOf(raw.points!), 9);
		expect((a![0] + b![0]) / 2).toBeCloseTo((raw.points![0]![0] + raw.points![1]![0]) / 2, 9);
		expect(out.box).toEqual({ x: a![0], y: a![1], w: b![0] - a![0], h: b![1] - a![1], angle: 0 });
	});

	test("lines within 8 degrees of horizontal and vertical snap to exactly level and plumb", () => {
		const flat = clean([segment(new Rng(52), [100, 100], 5, 300)], "line").out.points!;
		expect(flat[0]![1]).toBe(flat[1]![1]);
		const flatBack = clean([segment(new Rng(53), [400, 120], 180 - 6, 300)], "line").out.points!;
		expect(flatBack[0]![1]).toBe(flatBack[1]![1]);
		expect(flatBack[0]![0]).toBeGreaterThan(flatBack[1]![0]);
		const plumb = clean([segment(new Rng(54), [100, 100], 86, 300)], "line").out.points!;
		expect(plumb[0]![0]).toBe(plumb[1]![0]);
		const up = clean([segment(new Rng(55), [100, 400], -93, 300)], "line").out.points!;
		expect(up[0]![0]).toBe(up[1]![0]);
		expect(up[0]![1]).toBeGreaterThan(up[1]![1]);
	});

	test("a line 20 degrees off stays where it was drawn", () => {
		const { raw, out } = clean([segment(new Rng(56), [100, 100], 20, 300)], "line");
		expect(out.points).toEqual(raw.points);
	});

	test("the cut-off is 8 degrees", () => {
		const line = (deg: number): Recognition => ({
			kind: "line",
			confidence: 1,
			alternatives: [],
			box: { x: 0, y: 0, w: 0, h: 0, angle: 0 },
			points: [
				[0, 0],
				[200 * Math.cos(deg * DEG), 200 * Math.sin(deg * DEG)],
			],
		});
		expect(angleOf(beautify(line(7.9)).points!)).toBe(0);
		expect(angleOf(beautify(line(8.1)).points!)).toBeCloseTo(8.1, 9);
		expect(angleOf(beautify(line(37.5)).points!)).toBeCloseTo(45, 9);
		expect(angleOf(beautify(line(-37.5)).points!)).toBeCloseTo(-45, 9);
	});

	test("an arrow keeps its head and snaps its shaft", () => {
		const shaft = segment(new Rng(57), [100, 300], -4, 300);
		const raw = recognize([
			shaft,
			[
				[372, 275],
				[397, 285],
				[372, 305],
			],
		]);
		expect(raw.kind).toBe("arrow");
		const out = beautify(raw);
		expect(out.arrowHead).toBe(raw.arrowHead);
		expect(out.points![0]![1]).toBe(out.points![1]![1]);
	});

	test("a bent line keeps its elbow untouched", () => {
		const raw = recognize([
			[
				[100, 100],
				[100, 200],
				[100, 300],
				[200, 303],
				[300, 304],
			],
		]);
		expect(raw.kind).toBe("line");
		expect(raw.points).toHaveLength(3);
		expect(beautify(raw).points).toEqual(raw.points);
	});

	test("Shift snaps to 15 degree steps whatever the angle", () => {
		for (const [drawn, wanted] of [
			[20, 15],
			[37, 30],
			[41, 45],
			[58, 60],
			[-80, -75],
			[172, 165],
			[176, 180],
		] as const) {
			const raw = recognize([segment(new Rng(60 + drawn), [300, 300], drawn, 280)]);
			expect(raw.kind).toBe("line");
			const out = beautify(raw, { force: true });
			expect(angleOf(out.points!)).toBeCloseTo(wanted, 9);
			expect(lengthOf(out.points!)).toBeCloseTo(lengthOf(raw.points!), 9);
		}
	});
});

describe("beautify in general", () => {
	test("none and unrecognised ink pass through unchanged", () => {
		const none: Recognition = {
			kind: "none",
			confidence: 1,
			alternatives: [],
			box: { x: 1, y: 2, w: 3, h: 4, angle: 0 },
		};
		expect(beautify(none)).toEqual(none);
		expect(beautify(none, { force: true })).toEqual(none);
	});

	test("it does not mutate its input", () => {
		const raw = recognize([rectangle(new Rng(71), 300, 250, 200, 190, 5 * DEG)]);
		const copy = structuredClone(raw);
		beautify(raw);
		beautify(raw, { force: true });
		expect(raw).toEqual(copy);
	});

	test("over generated drawings it keeps the centre, is idempotent and only ever removes tilt or aspect", () => {
		for (const label of ["rectangle", "ellipse", "diamond", "triangle", "line", "arrow"] as const) {
			for (const s of generate(label, 60, 9001)) {
				const raw = recognize(s.strokes);
				if (raw.kind === "none") continue;
				for (const force of [false, true]) {
					const once = beautify(raw, { force });
					const twice = beautify(once, { force });
					expect(twice.box.w).toBeCloseTo(once.box.w, 6);
					expect(twice.box.h).toBeCloseTo(once.box.h, 6);
					expect(twice.box.angle).toBeCloseTo(once.box.angle, 9);
					if (raw.kind === "line" || raw.kind === "arrow") continue;
					expect(centreOf(once.box)[0]).toBeCloseTo(centreOf(raw.box)[0], 6);
					expect(centreOf(once.box)[1]).toBeCloseTo(centreOf(raw.box)[1], 6);
					if (raw.kind !== "triangle")
						expect(Math.abs(once.box.angle)).toBeLessThanOrEqual(Math.abs(raw.box.angle) + 1e-12);
				}
			}
		}
	});

	test("every generated ellipse within 10% of round comes out round, and no other ellipse does", () => {
		let round = 0;
		let oval = 0;
		for (const s of generate("ellipse", 150, 9002)) {
			const raw = recognize(s.strokes);
			if (raw.kind !== "ellipse") continue;
			const out = beautify(raw);
			const near = Math.abs(raw.box.w - raw.box.h) / Math.max(raw.box.w, raw.box.h) <= REGULAR_TOLERANCE;
			expect(out.box.w === out.box.h).toBe(near);
			if (near) round++;
			else oval++;
		}
		expect(round).toBeGreaterThan(0);
		expect(oval).toBeGreaterThan(0);
	});
});
