import { expect, test } from "bun:test";
import { recognize } from "../src";
import { generate, NEGATIVE_LABELS, SHAPE_LABELS } from "./synth";

/** Budget from the spec: under 2 ms per stroke on a slow laptop. */
const BUDGET_MS = 2;

test("microbenchmark: mean time per recognize() call", () => {
	const samples = [...SHAPE_LABELS, ...NEGATIVE_LABELS].flatMap((l) => generate(l, 60, 4242));

	// Warm up the JIT so the numbers reflect steady state, as in a long-lived editor session.
	for (let pass = 0; pass < 3; pass++) for (const s of samples) recognize(s.strokes);

	const times: number[] = [];
	for (let pass = 0; pass < 5; pass++) {
		for (const s of samples) {
			const t0 = performance.now();
			recognize(s.strokes);
			times.push(performance.now() - t0);
		}
	}
	times.sort((a, b) => a - b);
	const mean = times.reduce((a, b) => a + b, 0) / times.length;
	const p95 = times[Math.floor(times.length * 0.95)]!;
	const max = times[times.length - 1]!;
	console.log(
		`\nrecognize(): ${times.length} calls over ${samples.length} drawings | mean ${mean.toFixed(3)} ms | p95 ${p95.toFixed(3)} ms | max ${max.toFixed(3)} ms\n`,
	);

	// The budget is for a slow laptop; assert with headroom for CI noise on a fast one.
	expect(mean).toBeLessThan(BUDGET_MS);
	expect(p95).toBeLessThan(BUDGET_MS * 2);
});
