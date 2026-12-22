import { describe, expect, test } from "bun:test";
import { recognize } from "../src";
import type { Point, Recognition } from "../src";
import { AUTO_APPLY, evaluate, formatTable } from "./harness";
import { generate, NEGATIVE_LABELS, SHAPE_LABELS, type Sample, type ShapeLabel } from "./synth";

/**
 * Seed used by the assertions. The recognizer's thresholds were tuned on
 * other seeds (101, 202, 303), so this one is a genuine hold-out.
 */
const TEST_SEED = 7919;
const PER_CLASS = 200;

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe("accuracy on synthetic hand-drawn strokes", () => {
	const report = evaluate(TEST_SEED, PER_CLASS);
	console.log(`\n${formatTable(report)}\n`);

	for (const stats of report.classes.filter((c) => (SHAPE_LABELS as string[]).includes(c.label))) {
		test(`${stats.label}: >= 95% classified correctly`, () => {
			expect(stats.correct / stats.total).toBeGreaterThanOrEqual(0.95);
		});
		test(`${stats.label}: >= 85% of drawings are confident enough to auto-apply`, () => {
			expect(stats.autoApplied / stats.total).toBeGreaterThanOrEqual(0.85);
		});
	}

	for (const label of NEGATIVE_LABELS) {
		test(`${label}: rejected (none, or confidence < ${AUTO_APPLY})`, () => {
			const stats = report.classes.find((c) => c.label === label)!;
			expect(stats.correct / stats.total).toBeGreaterThanOrEqual(0.99);
		});
	}

	test("wrongly auto-applied rate (confidence >= 0.75 but wrong kind) < 1%", () => {
		expect(report.wrongAuto / report.total).toBeLessThan(0.01);
	});
});

describe("output contract", () => {
	const samples: Sample[] = [...SHAPE_LABELS, ...NEGATIVE_LABELS].flatMap((l) => generate(l, 40, TEST_SEED + 1));

	test("confidence is in [0,1] and alternatives are sorted, unique and exclude kind", () => {
		for (const s of samples) {
			const r = recognize(s.strokes);
			expect(r.confidence).toBeGreaterThanOrEqual(0);
			expect(r.confidence).toBeLessThanOrEqual(1);
			const kinds = r.alternatives.map((a) => a.kind);
			expect(kinds).not.toContain(r.kind);
			expect(new Set(kinds).size).toBe(kinds.length);
			for (let i = 1; i < r.alternatives.length; i++) {
				expect(r.alternatives[i - 1]!.confidence).toBeGreaterThanOrEqual(r.alternatives[i]!.confidence);
			}
			for (const a of r.alternatives) {
				expect(a.confidence).toBeGreaterThanOrEqual(0);
				expect(a.confidence).toBeLessThanOrEqual(1);
			}
		}
	});

	test("points/arrowHead are present exactly for the kinds that define them", () => {
		for (const s of samples) {
			const r = recognize(s.strokes);
			if (r.kind === "line" || r.kind === "arrow") expect([2, 3]).toContain(r.points!.length);
			else if (r.kind === "triangle") expect(r.points?.length).toBe(3);
			else expect(r.points).toBeUndefined();
			if (r.kind === "arrow") expect(["start", "end", "both"]).toContain(r.arrowHead!);
			else expect(r.arrowHead).toBeUndefined();
			for (const v of Object.values(r.box)) expect(Number.isFinite(v)).toBe(true);
		}
	});

	test("rectangle/ellipse/diamond boxes use the normalised angle range (-45°, 45°]", () => {
		for (const s of samples) {
			const r = recognize(s.strokes);
			if (r.kind === "rectangle" || r.kind === "ellipse" || r.kind === "diamond") {
				expect(r.box.angle).toBeGreaterThan(-Math.PI / 4 - 1e-9);
				expect(r.box.angle).toBeLessThanOrEqual(Math.PI / 4 + 1e-9);
			}
		}
	});
});

describe("geometry fidelity of confident results", () => {
	const N = 150;
	const confident = (r: Recognition, kind: string) => r.kind === kind && r.confidence >= AUTO_APPLY;

	for (const kind of ["rectangle", "diamond", "ellipse"] as const) {
		test(`${kind}: centre and size match the drawn shape`, () => {
			let checked = 0;
			let good = 0;
			for (const s of generate(kind, N, TEST_SEED + 2)) {
				const r = recognize(s.strokes);
				if (!confident(r, kind)) continue;
				checked++;
				const t = s.truth!;
				const longest = Math.max(t.box!.w, t.box!.h);
				const shortest = Math.min(t.box!.w, t.box!.h);
				const cx = r.box.x + r.box.w / 2;
				const cy = r.box.y + r.box.h / 2;
				const rl = Math.max(r.box.w, r.box.h);
				const rs = Math.min(r.box.w, r.box.h);
				const centreOk = dist([cx, cy], t.center!) <= 0.06 * longest + 3;
				const sizeOk = Math.abs(rl - longest) <= 0.12 * longest + 4 && Math.abs(rs - shortest) <= 0.15 * longest + 4;
				// Orientation is only meaningful when the shape is clearly elongated.
				let angleOk = true;
				if (longest / shortest > 1.3) {
					const longAxis = (b: { w: number; h: number; angle: number }) =>
						b.w >= b.h ? b.angle : b.angle + Math.PI / 2;
					// Axis directions are equal modulo 180°; fold the difference into [0, 90°].
					const diff = (((longAxis(r.box) - longAxis(t.box!)) % Math.PI) + Math.PI) % Math.PI;
					angleOk = Math.min(diff, Math.PI - diff) <= (12 * Math.PI) / 180;
				}
				if (centreOk && sizeOk && angleOk) good++;
			}
			expect(checked).toBeGreaterThan(N * 0.8);
			expect(good / checked).toBeGreaterThanOrEqual(0.9);
		});
	}

	test("triangle: fitted vertices are close to the drawn vertices", () => {
		let checked = 0;
		let good = 0;
		for (const s of generate("triangle", N, TEST_SEED + 2)) {
			const r = recognize(s.strokes);
			if (!confident(r, "triangle")) continue;
			checked++;
			const truth = s.truth!.vertices!;
			const side = Math.max(dist(truth[0]!, truth[1]!), dist(truth[1]!, truth[2]!), dist(truth[2]!, truth[0]!));
			const ok = truth.every((v) => r.points!.some((p) => dist(p, v) <= 0.1 * side + 4));
			if (ok) good++;
		}
		expect(checked).toBeGreaterThan(N * 0.8);
		expect(good / checked).toBeGreaterThanOrEqual(0.9);
	});

	for (const kind of ["line", "arrow"] as const) {
		test(`${kind}: endpoints, bend and (arrow) head side match the drawing`, () => {
			let checked = 0;
			let endpointsOk = 0;
			let bendOk = 0;
			let headOk = 0;
			for (const s of generate(kind, N, TEST_SEED + 2)) {
				const r = recognize(s.strokes);
				if (!confident(r, kind)) continue;
				checked++;
				const t = s.truth!;
				const pts = r.points!;
				const len = dist(t.endpoints![0], t.endpoints![1]);
				const tol = Math.max(8, 0.08 * len);
				if (dist(pts[0]!, t.endpoints![0]) <= tol && dist(pts[pts.length - 1]!, t.endpoints![1]) <= tol) endpointsOk++;
				if ((pts.length === 3) === t.bend) bendOk++;
				if (kind === "line" || r.arrowHead === t.arrowHead) headOk++;
			}
			expect(checked).toBeGreaterThan(N * 0.8);
			expect(endpointsOk / checked).toBeGreaterThanOrEqual(0.9);
			expect(bendOk / checked).toBeGreaterThanOrEqual(0.9);
			expect(headOk / checked).toBeGreaterThanOrEqual(0.95);
		});
	}
});

describe("scale", () => {
	test("results do not depend on the zoom the strokes were captured at", () => {
		const labels: ShapeLabel[] = [...SHAPE_LABELS];
		for (const label of labels) {
			for (const zoom of [0.25, 3]) {
				for (const s of generate(label, 25, TEST_SEED + 3)) {
					const base = recognize(s.strokes);
					// Same drawing, expressed in world units at `zoom` screen px per unit.
					const world = s.strokes.map((st) => st.map((p): Point => [p[0] / zoom, p[1] / zoom]));
					const r = recognize(world, { scale: zoom });
					expect(r.kind).toBe(base.kind);
					expect(r.confidence).toBeCloseTo(base.confidence, 6);
					expect(r.box.w * zoom).toBeCloseTo(base.box.w, 4);
					expect(r.box.x * zoom).toBeCloseTo(base.box.x, 4);
				}
			}
		}
	});

	test("a small drawing in world units is judged at its on-screen size", () => {
		// A 6-unit square is 12 px on screen at zoom 2: too small to call a shape.
		const square: Point[][] = [
			[
				[0, 0],
				[6, 0],
				[6, 6],
				[0, 6],
				[0, 0],
			],
		];
		expect(recognize(square, { scale: 2 }).kind).toBe("none");
		// The same 6-unit drawing zoomed to 60 px is a clear rectangle.
		expect(recognize(square, { scale: 10 }).kind).toBe("rectangle");
	});

	test("invalid scale falls back to 1", () => {
		const line: Point[][] = [
			[
				[0, 0],
				[200, 0],
			],
		];
		for (const scale of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(recognize(line, { scale }).kind).toBe("line");
		}
	});
});

describe("edge cases and exact input", () => {
	test("no usable ink returns none with an empty box and does not throw", () => {
		for (const input of [
			[],
			[[]],
			[[[5, 5]]],
			[
				[
					[5, 5],
					[5, 5],
					[5, 5],
				],
			],
			[
				[
					[Number.NaN, 1],
					[2, 3],
				],
			],
		] as Point[][][]) {
			const r = recognize(input);
			expect(r.kind).toBe("none");
			expect(r.alternatives).toEqual([]);
		}
	});

	test("a dot or a tiny tick is none", () => {
		expect(
			recognize([
				[
					[100, 100],
					[101, 100],
					[101, 101],
					[100, 101],
				],
			]).kind,
		).toBe("none");
		expect(
			recognize([
				[
					[100, 100],
					[104, 103],
				],
			]).kind,
		).toBe("none");
	});

	test("a two-point stroke is a line, whichever way it points", () => {
		for (const [a, b] of [
			[
				[0, 0],
				[120, 0],
			],
			[
				[0, 0],
				[0, 120],
			],
			[
				[300, 40],
				[20, 400],
			],
			[
				[10, 10],
				[10, -90],
			],
		] as [Point, Point][]) {
			const r = recognize([[a, b]]);
			expect(r.kind).toBe("line");
			expect(r.confidence).toBeGreaterThan(0.9);
			expect(dist(r.points![0]!, a)).toBeLessThan(1);
			expect(dist(r.points![1]!, b)).toBeLessThan(1);
		}
	});

	test("exact circle, square, diamond and triangle outlines", () => {
		const circle: Point[] = Array.from({ length: 73 }, (_, i): Point => [
			200 + 80 * Math.cos((i / 72) * 2 * Math.PI),
			200 + 80 * Math.sin((i / 72) * 2 * Math.PI),
		]);
		const rc = recognize([circle]);
		expect(rc.kind).toBe("ellipse");
		expect(rc.confidence).toBeGreaterThan(0.9);
		expect(rc.box.w).toBeCloseTo(160, 0);
		expect(rc.box.h).toBeCloseTo(160, 0);

		const square: Point[] = [
			[100, 100],
			[300, 100],
			[300, 300],
			[100, 300],
			[100, 100],
		];
		const rs = recognize([square]);
		expect(rs.kind).toBe("rectangle");
		expect(rs.confidence).toBeGreaterThan(0.9);
		expect(rs.box).toMatchObject({
			x: expect.closeTo(100, 0),
			y: expect.closeTo(100, 0),
			w: expect.closeTo(200, 0),
			h: expect.closeTo(200, 0),
		});
		expect(rs.box.angle).toBeCloseTo(0, 3);

		const diamond: Point[] = [
			[200, 100],
			[320, 200],
			[200, 300],
			[80, 200],
			[200, 100],
		];
		const rd = recognize([diamond]);
		expect(rd.kind).toBe("diamond");
		expect(rd.confidence).toBeGreaterThan(0.9);

		const triangle: Point[] = [
			[200, 100],
			[320, 300],
			[80, 300],
			[200, 100],
		];
		const rt = recognize([triangle]);
		expect(rt.kind).toBe("triangle");
		expect(rt.confidence).toBeGreaterThan(0.9);
		for (const v of triangle.slice(0, 3)) expect(rt.points!.some((p) => dist(p, v) < 3)).toBe(true);
	});

	test("a rectangle drawn as four separate strokes", () => {
		const r = recognize([
			[
				[100, 100],
				[300, 101],
			],
			[
				[301, 99],
				[299, 220],
			],
			[
				[300, 221],
				[102, 219],
			],
			[
				[99, 220],
				[101, 98],
			],
		]);
		expect(r.kind).toBe("rectangle");
		expect(r.confidence).toBeGreaterThan(0.75);
	});

	test("an arrow drawn as a shaft plus a separate head stroke", () => {
		const r = recognize([
			[
				[100, 200],
				[200, 201],
				[300, 200],
				[400, 200],
			],
			[
				[372, 180],
				[400, 200],
				[372, 221],
			],
		]);
		expect(r.kind).toBe("arrow");
		expect(r.arrowHead).toBe("end");
		expect(r.confidence).toBeGreaterThan(0.75);
		expect(dist(r.points![0]!, [100, 200])).toBeLessThan(5);
		expect(dist(r.points![1]!, [400, 200])).toBeLessThan(5);
	});

	test("a double-headed arrow reports both heads", () => {
		const r = recognize([
			[
				[100, 200],
				[250, 201],
				[400, 200],
			],
			[
				[372, 180],
				[400, 200],
				[372, 221],
			],
			[
				[128, 180],
				[100, 200],
				[128, 221],
			],
		]);
		expect(r.kind).toBe("arrow");
		expect(r.arrowHead).toBe("both");
	});

	test("an L-shaped stroke is a line with one elbow point", () => {
		const r = recognize([
			[
				[100, 100],
				[100, 200],
				[100, 300],
				[200, 300],
				[300, 300],
			],
		]);
		expect(r.kind).toBe("line");
		expect(r.points).toHaveLength(3);
		expect(dist(r.points![1]!, [100, 300])).toBeLessThan(6);
	});

	test("a drawing that is two primitives is not auto-applied as either", () => {
		// A circle with a straight line through it: neither a shape nor a line explains the ink.
		const circle: Point[] = Array.from({ length: 73 }, (_, i): Point => [
			200 + 80 * Math.cos((i / 72) * 2 * Math.PI),
			200 + 80 * Math.sin((i / 72) * 2 * Math.PI),
		]);
		const r = recognize([
			circle,
			[
				[100, 200],
				[300, 200],
			],
		]);
		expect(r.kind === "none" || r.confidence < AUTO_APPLY).toBe(true);
	});

	test("more than 12 strokes is never one primitive and stays cheap", () => {
		const strokes: Point[][] = Array.from({ length: 40 }, (_, i): Point[] => [
			[i * 10, 0],
			[i * 10 + 5, 300],
		]);
		const t0 = performance.now();
		const r = recognize(strokes);
		expect(performance.now() - t0).toBeLessThan(20);
		expect(r.kind).toBe("none");
	});

	test("a very long raw stroke (20k pointer samples) is handled within budget", () => {
		const pts: Point[] = Array.from({ length: 20000 }, (_, i): Point => [
			100 + 300 * Math.cos((i / 20000) * 2 * Math.PI),
			100 + 200 * Math.sin((i / 20000) * 2 * Math.PI),
		]);
		const t0 = performance.now();
		const r = recognize([pts]);
		expect(performance.now() - t0).toBeLessThan(20);
		expect(r.kind).toBe("ellipse");
	});
});

describe("calibration under sloppier drawing (2x the default imperfection)", () => {
	// Thresholds were tuned at noise 1; this checks that confidence stays honest
	// when the input is clearly worse than what the tuning saw.
	const report = evaluate(TEST_SEED + 5, PER_CLASS, 2);
	console.log(`\nnoise x2:\n${formatTable(report)}\n`);

	for (const stats of report.classes.filter((c) => (SHAPE_LABELS as string[]).includes(c.label))) {
		test(`${stats.label}: >= 90% classified correctly`, () => {
			expect(stats.correct / stats.total).toBeGreaterThanOrEqual(0.9);
		});
	}

	test("wrongly auto-applied rate stays < 1%", () => {
		expect(report.wrongAuto / report.total).toBeLessThan(0.01);
	});
});
