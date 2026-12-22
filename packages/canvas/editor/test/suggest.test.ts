import { describe, expect, test } from "bun:test";
import { createScene, type ImageElement, type Scene, type ShapeElement } from "@opal/canvas-model";
import {
	applyJudge,
	normalizeLabel,
	rankSuccessors,
	resolveNode,
	surroundings,
	type SuccessorData,
	type Suggestion,
} from "../src/suggest";
import { createShape, defaultsForTest } from "./helpers";

const data: SuccessorData = {
	version: 1,
	nodes: {
		s3: { label: "Amazon S3", icon: "logos:aws-s3", kind: "source" },
		snowflake: { label: "Snowflake", icon: "vendors:snowflake", kind: "storage" },
		dbt: { label: "dbt", icon: "logos:dbt", kind: "transform" },
		tableau: { label: "Tableau", icon: "logos:tableau-icon", kind: "serve" },
		powerbi: { label: "Power BI", icon: "logos:microsoft-power-bi", kind: "serve" },
		streamlit: { label: "Streamlit", icon: "logos:streamlit", kind: "serve" },
		task: { label: "Snowflake task", icon: "snowflake:task", kind: "orchestrate" },
	},
	next: { s3: ["snowflake"], snowflake: ["dbt", "tableau", "powerbi", "streamlit", "task"] },
	byIcon: { "vendors:snowflake": "snowflake", "logos:dbt": "dbt", "logos:aws-s3": "s3" },
	byLabel: {
		snowflake: "snowflake",
		"amazon s3": "s3",
		s3: "s3",
		dbt: "dbt",
		tableau: "tableau",
		"power bi": "powerbi",
	},
};

const src = { id: "src", label: "Snowflake" };
const rank = (over: Partial<Parameters<typeof rankSuccessors>[0]> = {}): Suggestion[] =>
	rankSuccessors({ data, source: src, board: [], connected: new Set(), recent: [], ...over });

describe("label normalisation and lookup", () => {
	test("lowercases, strips accents and joins words", () => {
		expect(normalizeLabel("  Power-BI  Service ")).toBe("power bi service");
		expect(normalizeLabel("Crème Brûlée")).toBe("creme brulee");
	});

	test("an icon key wins over the label", () => {
		expect(resolveNode(data, { label: "My lake", icon: "logos:aws-s3" })).toBe("s3");
		expect(resolveNode(data, { label: "SNOWFLAKE" })).toBe("snowflake");
		expect(resolveNode(data, { label: "Unknown thing" })).toBeNull();
	});
});

describe("successor ranking", () => {
	test("follows the map order and carries label, icon and kind", () => {
		const out = rank();
		expect(out.map((s) => s.node)).toEqual(["dbt", "tableau", "powerbi", "streamlit", "task"]);
		expect(out[0]).toMatchObject({ label: "dbt", icon: "logos:dbt", kind: "transform" });
	});

	test("an unknown source has no static candidates, only recent picks", () => {
		expect(rank({ source: { id: "x", label: "Mystery" } })).toEqual([]);
		expect(rank({ source: { id: "x", label: "Mystery" }, recent: ["tableau"] }).map((s) => s.node)).toEqual([
			"tableau",
		]);
	});

	test("recently picked steps rise", () => {
		const out = rank({ recent: ["streamlit"] });
		expect(out[0]!.node).toBe("dbt");
		expect(out.findIndex((s) => s.node === "streamlit")).toBeLessThan(3);
	});

	test("a step already on the board and not linked is promoted and points at that node", () => {
		const out = rank({ board: [{ id: "tab1", label: "Tableau" }] });
		expect(out[0]).toMatchObject({ node: "tableau", existing: "tab1" });
	});

	test("a step already linked to the source sinks", () => {
		const out = rank({ board: [{ id: "dbt1", label: "dbt" }], connected: new Set(["dbt1"]) });
		expect(out[0]!.node).toBe("tableau");
		expect(out.find((s) => s.node === "dbt")!.existing).toBeUndefined();
	});

	test("the limit caps the list and never returns the source's own node", () => {
		expect(rank({ limit: 2 })).toHaveLength(2);
		expect(rank({ source: { id: "s", label: "dbt" }, recent: ["dbt"] }).map((s) => s.node)).not.toContain("dbt");
	});
});

describe("judge reranking", () => {
	const ranked = rank();

	test("a confident answer reorders", () => {
		const out = applyJudge(ranked, {
			choice: "streamlit",
			probabilities: { dbt: 0.05, tableau: 0.05, powerbi: 0.05, streamlit: 0.8, task: 0.05 },
		});
		expect(out[0]!.node).toBe("streamlit");
		expect(out).toHaveLength(ranked.length);
	});

	test("a vague answer only nudges", () => {
		const out = applyJudge(ranked, {
			choice: "tableau",
			probabilities: { dbt: 0.22, tableau: 0.24, powerbi: 0.18, streamlit: 0.18, task: 0.18 },
		});
		expect(out[0]!.node).toBe("dbt");
	});

	test("none-of-these or all-zero leaves the static order", () => {
		expect(applyJudge(ranked, { choice: null, probabilities: { dbt: 0.1, tableau: 0.1 } }).map((s) => s.node)).toEqual(
			ranked.map((s) => s.node),
		);
		expect(applyJudge(ranked, { choice: "dbt", probabilities: {} }).map((s) => s.node)).toEqual(
			ranked.map((s) => s.node),
		);
	});

	test("does not mutate its input", () => {
		const copy = [...ranked];
		applyJudge(ranked, { choice: "task", probabilities: { task: 1 } });
		expect(ranked).toEqual(copy);
	});
});

describe("board surroundings", () => {
	test("describes labelled shapes and icon nodes, who is linked, and the nearest labels", () => {
		const d = defaultsForTest();
		const label = (el: ShapeElement, text: string): ShapeElement => ({ ...el, label: { text } });
		const a = label(createShape("rectangle", { x: 0, y: 0, w: 100, h: 50 }, d), "Snowflake");
		const near = label(createShape("rectangle", { x: 200, y: 0, w: 100, h: 50 }, d), "dbt");
		const far = label(createShape("rectangle", { x: 2000, y: 0, w: 100, h: 50 }, d), "Tableau");
		const icon: ImageElement = {
			...createShape("rectangle", { x: 0, y: 200, w: 64, h: 64 }, d),
			type: "image",
			assetId: "a1",
		} as unknown as ImageElement;
		const conn = {
			id: "c",
			type: "connector",
			start: { elementId: a.id, gap: 4 },
			end: { elementId: near.id, gap: 4 },
		} as unknown as Scene["elements"][number];
		const scene: Scene = {
			...createScene(),
			elements: [a, near, far, icon, conn],
			assets: {
				a1: {
					id: "a1",
					mime: "image/svg+xml",
					data: "<svg/>",
					width: 1,
					height: 1,
					source: { iconKey: "logos:dbt", packId: "logos", license: "MIT" },
				},
			},
		};
		const s = surroundings(scene, a.id);
		expect(s.source).toMatchObject({ id: a.id, label: "Snowflake" });
		expect(s.board.map((b) => b.id)).toEqual([a.id, near.id, far.id, icon.id]);
		expect(s.board.find((b) => b.id === icon.id)!.icon).toBe("logos:dbt");
		expect([...s.connected]).toEqual([near.id]);
		expect(s.neighbours).toEqual(["dbt", "Tableau"]);
	});
});
