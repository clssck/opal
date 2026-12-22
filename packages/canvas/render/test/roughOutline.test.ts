import { describe, expect, test } from "bun:test";
import { RoughGenerator } from "roughjs/bin/generator";
import { roughOutlineSets } from "../src/drawable";

const gen = new RoughGenerator();

const PATHS = [
	"M0 0L120 40",
	"M0 0L60 0L60 80L140 80",
	"M0 0Q40 -30 80 0T160 0",
	"M10 10C40 0 70 60 100 10S160 40 180 20",
	"M0 0L50 50\nL100 0",
	"M5 5L- 20 30",
	"M0 0A20 20 0 1 0 40 0A20 20 0 1 0 0 0Z",
	"M0 0L10 10ZM30 30L60 30L60 60Z",
];

const OPTIONS = [
	{
		seed: 7,
		roughness: 1,
		strokeWidth: 2,
		stroke: "#112233",
		fill: undefined,
		fillStyle: "solid",
		curveFitting: 0.95,
		preserveVertices: true,
		disableMultiStroke: false,
	},
	{
		seed: 91234,
		roughness: 0.4,
		strokeWidth: 1,
		stroke: "#abcdef",
		fill: undefined,
		fillStyle: "solid",
		curveFitting: 0.95,
		preserveVertices: true,
		disableMultiStroke: true,
	},
	{
		seed: 3,
		roughness: 2.5,
		strokeWidth: 4,
		stroke: "#000000",
		fill: undefined,
		fillStyle: "solid",
		disableMultiStrokeFill: true,
	},
];

describe("roughOutlineSets", () => {
	test("returns exactly the sets rough.js draws for an unfilled outline, same seed and same jitter", () => {
		for (const d of PATHS) {
			for (const options of OPTIONS) {
				expect(roughOutlineSets(d, options)).toEqual(gen.path(d, options).sets);
			}
		}
	});

	test("an empty path and a stroke of none draw nothing, like rough.js", () => {
		expect(roughOutlineSets("", OPTIONS[0]!)).toEqual(gen.path("", OPTIONS[0]!).sets);
		const none = { ...OPTIONS[0]!, stroke: "none" };
		expect(roughOutlineSets("M0 0L10 10", none)).toEqual(gen.path("M0 0L10 10", none).sets);
	});
});
