/**
 * Shared evaluation harness: runs the recognizer over generated samples and
 * aggregates the statistics the test suite asserts on. Also runnable on its
 * own to inspect or tune the recognizer:
 *
 *   bun test/harness.ts [seed] [samplesPerClass] [-v]
 *
 * `-v` lists every failing sample so the generator can be replayed.
 */
import { recognize } from "../src";
import type { Recognition } from "../src";
import { generate, NEGATIVE_LABELS, SHAPE_LABELS, type Sample, type SampleLabel, type ShapeLabel } from "./synth";

/** Confidence at or above which a result is considered safe to apply automatically. */
export const AUTO_APPLY = 0.75;

export interface ClassStats {
	label: SampleLabel;
	total: number;
	/** Shapes: kind === label. Negatives: kind 'none' or confidence below AUTO_APPLY. */
	correct: number;
	/** Shapes: correct AND confidence >= AUTO_APPLY. */
	autoApplied: number;
	/** Any sample where confidence >= AUTO_APPLY and kind is a shape different from the truth. */
	wrongAuto: number;
	/** Mean time per recognize() call for this class, ms. */
	meanMs: number;
	failures: { index: number; got: Recognition }[];
	/** Correct kind but confidence below AUTO_APPLY (shapes only). */
	lowConfidence: { index: number; got: Recognition }[];
}

export interface Report {
	classes: ClassStats[];
	total: number;
	wrongAuto: number;
	samples: Map<SampleLabel, Sample[]>;
}

const isShape = (l: SampleLabel): l is ShapeLabel => (SHAPE_LABELS as string[]).includes(l);

export function evaluate(
	seed: number,
	perClass: number,
	noise = 1,
	labels: SampleLabel[] = [...SHAPE_LABELS, ...NEGATIVE_LABELS],
): Report {
	const classes: ClassStats[] = [];
	const samples = new Map<SampleLabel, Sample[]>();
	let total = 0;
	let wrongAuto = 0;
	for (const label of labels) {
		const set = generate(label, perClass, seed, noise);
		samples.set(label, set);
		const st: ClassStats = {
			label,
			total: set.length,
			correct: 0,
			autoApplied: 0,
			wrongAuto: 0,
			meanMs: 0,
			failures: [],
			lowConfidence: [],
		};
		let ms = 0;
		set.forEach((s, index) => {
			const t0 = performance.now();
			const got = recognize(s.strokes);
			ms += performance.now() - t0;
			const confident = got.kind !== "none" && got.confidence >= AUTO_APPLY;
			let ok: boolean;
			if (isShape(label)) {
				ok = got.kind === label;
				if (ok && confident) st.autoApplied++;
				else if (ok) st.lowConfidence.push({ index, got });
			} else {
				ok = got.kind === "none" || got.confidence < AUTO_APPLY;
			}
			if (confident && got.kind !== label) st.wrongAuto++;
			if (ok) st.correct++;
			else st.failures.push({ index, got });
		});
		st.meanMs = ms / set.length;
		total += st.total;
		wrongAuto += st.wrongAuto;
		classes.push(st);
	}
	return { classes, total, wrongAuto, samples };
}

export function formatTable(r: Report): string {
	const rows = ["class       n   accuracy  auto-applied  wrong-auto  mean ms"];
	for (const c of r.classes) {
		const pct = (x: number) => `${((100 * x) / c.total).toFixed(1)}%`.padStart(8);
		const kind = isShape(c.label) ? "shape" : "negative";
		rows.push(
			`${c.label.padEnd(10)} ${String(c.total).padStart(4)}  ${pct(c.correct)}  ${
				kind === "shape" ? pct(c.autoApplied) : "       -"
			}      ${String(c.wrongAuto).padStart(6)}    ${c.meanMs.toFixed(3)}`,
		);
	}
	rows.push(`wrongly auto-applied: ${r.wrongAuto}/${r.total} = ${((100 * r.wrongAuto) / r.total).toFixed(2)}%`);
	return rows.join("\n");
}

if (import.meta.main) {
	const args = process.argv.slice(2).filter((a) => !a.startsWith("-"));
	const seed = Number(args[0] ?? 1);
	const n = Number(args[1] ?? 200);
	const noiseArg = process.argv.find((a) => a.startsWith("--noise="));
	const noise = noiseArg ? Number(noiseArg.slice("--noise=".length)) : 1;
	const verbose = process.argv.includes("-v");
	const report = evaluate(seed, n, noise);
	console.log(formatTable(report));
	if (verbose) {
		for (const c of report.classes) {
			const show = (tag: string, list: { index: number; got: Recognition }[]) => {
				for (const f of list.slice(0, 10)) {
					const s = report.samples.get(c.label)![f.index]!;
					console.log(
						`${tag} ${c.label}#${f.index} strokes=${s.strokes.length} -> ${f.got.kind} ${f.got.confidence.toFixed(2)} alts=${f.got.alternatives
							.map((a) => `${a.kind}:${a.confidence.toFixed(2)}`)
							.join(",")}`,
					);
				}
			};
			show("FAIL", c.failures);
			show("LOW ", c.lowConfidence);
		}
	}
}
